import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { ACP_PROTOCOL_VERSION } from '../acp/generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { FakeAcpChild } from '../acp/process/testing/acp-scripted-connection.test-fixture'
import { agentModelCatalogEntryWithSuccess } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'

it('lets a relisted Grok default replace the model an earlier chat recorded', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-grok-configured-default-'))
  try {
    const grokHome = join(root, 'home', '.grok')
    const executable = join(root, process.platform === 'win32' ? 'grok.cmd' : 'grok')
    await mkdir(grokHome, { recursive: true })
    await writeFile(executable, '', { mode: 0o755 })
    const spec = acpLaunchSpecFor('grok')
    if (!spec) {
      throw new Error('grok has no ACP launch spec')
    }
    const probe = createAcpModelCatalogProbe(spec, {
      dataDirectory: join(root, 'data'),
      homePath: join(root, 'home'),
      resolveEnvironment: async () => ({ PATH: root }),
      resolveCommand: () => executable,
      connect: (spawn, options) => {
        const child = new FakeAcpChild(spawn, options)
        child.agent.on('initialize', (frame) =>
          child.agent.reply(frame, {
            protocolVersion: ACP_PROTOCOL_VERSION,
            agentCapabilities: {},
            _meta: {
              modelState: {
                currentModelId: 'grok-b',
                availableModels: [
                  { modelId: 'grok-a', name: 'Grok A' },
                  { modelId: 'grok-b', name: 'Grok B' }
                ]
              }
            }
          })
        )
        return child
      }
    })

    const listed = await probe({ variable: 'GROK_HOME', path: grokHome })
    expect(listed.configured).toEqual({ model: 'grok-b' })

    // An earlier chat recorded grok-a as the model unpicked chats start on.
    const identity = { agent: 'grok', fingerprint: 'grok-home' }
    const previous = agentModelCatalogEntryWithSuccess(
      undefined,
      identity,
      { models: listed.models, origin: 'probe', configured: { model: 'grok-a' } },
      'discovery',
      1
    )
    const relisted = agentModelCatalogEntryWithSuccess(
      previous ?? undefined,
      identity,
      listed,
      'discovery',
      2
    )
    expect(relisted?.models.find((model) => model.isDefault)?.id).toBe('grok-b')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
