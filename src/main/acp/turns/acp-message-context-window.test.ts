// A message must never run in a context window other than the one it asked for.
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from '../session/testing/acp-scripted-run.test-fixture'
import { isAcpReadySession } from '../session/children/acp-structured-child'
import { applyAcpSessionOption } from '../options/acp-session-option-write'
import { prepareAcpMessageOptions } from './acp-message-execution-options'

const ConfigWrite = lazyZodSchema(() => z.object({ configId: z.string(), value: z.string() }))
const ModelWrite = lazyZodSchema(() =>
  z.object({
    modelId: z.string(),
    _meta: z.object({ contextWindow: z.number() }).optional()
  })
)

afterEach(removeScriptedAcpRunFolders)

type Size = { small: string; big: string }

/** An agent that runs `confirmed` whatever size it is asked for, and resets effort with the size.
 *  `relists`: Grok relists its models instead of saying which size it runs. */
async function openSizedChat(
  agentId: 'cursor' | 'grok',
  sizes: Size,
  confirmed?: string,
  relists?: () => boolean,
  announceAfterMs?: number
) {
  const running = { size: sizes.small, effort: 'high' }
  const select = (id: string, currentValue: string, values: string[], category: string) => ({
    type: 'select',
    id,
    name: id,
    category,
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  })
  const configOptions = () => [
    select('effort', running.effort, ['low', 'high'], 'thought_level'),
    ...(agentId === 'cursor'
      ? [
          select('model', 'm', ['m'], 'model'),
          select('context', running.size, Object.values(sizes), 'model_config')
        ]
      : [])
  ]
  const { session } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: acpLaunchSpecFor(agentId)!,
    script: ({ agent }) => {
      const contextWindows = Object.values(sizes).map(Number)
      const _meta = { contextWindows, totalContextTokens: contextWindows[0] }
      const models = { currentModelId: 'm', availableModels: [{ modelId: 'm', name: 'M', _meta }] }
      agent.on('session/new', (frame) =>
        agent.reply(frame, {
          sessionId: 'agent-1',
          configOptions: configOptions(),
          ...(agentId === 'grok' ? { models } : {})
        })
      )
      const resize = (size: string) => {
        running.size = confirmed ?? size
        running.effort = 'high'
      }
      agent.on('session/set_config_option', (frame) => {
        const { configId, value } = ConfigWrite.parse(frame.params)
        if (configId === 'context') {
          resize(value)
        } else if (configId === 'effort') {
          running.effort = value
        }
        agent.reply(frame, { configOptions: configOptions() })
      })
      agent.on('session/set_model', (frame) => {
        const { modelId, _meta: asked } = ModelWrite.parse(frame.params)
        if (relists?.()) {
          agent.notify('_x.ai/models/update', models)
          agent.reply(frame, { _meta: { model: { Ok: modelId } } })
          return
        }
        resize(String(asked?.contextWindow))
        agent.reply(frame, { _meta: { model: { Ok: modelId } } })
        // Grok 2 says so after its reply, Grok 1 before it.
        const announce = () =>
          agent.notify('_x.ai/session_notification', {
            sessionId: 'agent-1',
            update: {
              sessionUpdate: 'model_changed',
              model_id: modelId,
              context_window_selection: Number(running.size)
            }
          })
        if (announceAfterMs === undefined) {
          announce()
        } else {
          setTimeout(announce, announceAfterMs)
        }
      })
    }
  })
  if (!isAcpReadySession(session)) {
    throw new Error('expected a ready chat')
  }
  const prepare = (options: Record<string, string>) =>
    prepareAcpMessageOptions(
      session,
      options,
      (key, value) =>
        applyAcpSessionOption(session, { key, value }, { agent: agentId, timeoutMs: 5_000 }),
      () => true
    )
  return { running, prepare }
}

it.each([
  ['cursor', { small: '300k', big: '1m' }],
  ['grok', { small: '256000', big: '500000' }]
] as const)('stops a message whose %s agent confirms another size', async (agentId, sizes) => {
  const refusing = await openSizedChat(agentId, sizes, sizes.small)
  await expect(refusing.prepare({ contextWindow: sizes.big })).rejects.toThrow(
    'did not switch to the selected context window'
  )

  const { running, prepare } = await openSizedChat(agentId, sizes)
  await prepare({ effort: 'low' })
  await expect(prepare({ contextWindow: sizes.big, effort: 'low' })).resolves.toMatchObject({
    applied: true
  })
  expect(running).toEqual({ size: sizes.big, effort: 'low' })
})

it('asks Grok for a size again until Grok says it runs', async () => {
  let asked = 0
  const sizes = { small: '256000', big: '500000' }
  const { running, prepare } = await openSizedChat('grok', sizes, undefined, () => ++asked === 1)
  await expect(prepare({ contextWindow: sizes.big })).rejects.toThrow('did not switch')
  await expect(prepare({ contextWindow: sizes.big })).resolves.toMatchObject({ applied: true })
  expect(running.size).toBe(sizes.big)
})

it('does not take the default size for granted after an unanswered change', async () => {
  let asked = 0
  const sizes = { small: '256000', big: '500000' }
  const { prepare } = await openSizedChat('grok', sizes, sizes.big, () => ++asked === 1, 50)
  await expect(prepare({ contextWindow: sizes.big })).rejects.toThrow('did not switch')
  await expect(prepare({ contextWindow: sizes.small })).rejects.toThrow('did not switch')
  await expect(prepare({ contextWindow: sizes.big })).resolves.toMatchObject({ applied: true })
})
