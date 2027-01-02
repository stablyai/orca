import type { SubmissionRejectionFact } from '#shared/agent-session/failures/agent-session-failure'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { KILO_LAUNCH_SPEC } from '../../../kilo/kilo-acp-launch-spec'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { ACP_PROTOCOL_VERSION } from '../../generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'
import { acquireAcpStructuredSession } from '../acp-structured-acquire'
import { AcpStructuredChildren } from '../children/acp-structured-child-lifecycle'
import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionLifecycleEvent } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionTransitionStep } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'

const ConfigOption = lazyZodSchema(() => z.object({ configId: z.string(), value: z.string() }))
const folders: string[] = []

export async function removeScriptedAcpRunFolders(): Promise<void> {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
}

/** Acquires and opens an ACP chat on a scripted agent, as a memory upkeep run or a chat. */
export async function acquireScriptedAcpRun(input: {
  toolFree: boolean
  spec?: AcpLaunchSpec
  permissionMode?: 'full-access'
  initializeMeta?: Record<string, unknown>
  script?: (child: FakeAcpChild) => void
  written?: () => Promise<{ ok: true }>
}) {
  const spec = input.spec ?? KILO_LAUNCH_SPEC
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-acp-scripted-data-'))
  const botFolder = await mkdtemp(join(tmpdir(), 'orca-acp-scripted-bot-'))
  const runFolder = await mkdtemp(join(dataDirectory, 'run-'))
  folders.push(dataDirectory, botFolder)
  const settled: unknown[] = []
  const steps: StructuredAgentSessionTransitionStep[] = []
  const activities: (AgentSessionTurnActivity | null)[] = []
  const lifecycleEvents: StructuredAgentSessionLifecycleEvent[] = []
  const deps = {
    spec,
    resolveLaunch: async () => ({
      spec,
      command: 'agent',
      prefixArgs: [],
      args: ['acp'],
      cwd: botFolder,
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: null,
      ...(input.toolFree ? { toolFree: { cwd: runFolder } } : {})
    }),
    dataDirectory,
    connect: (spawn: never, options: never) => (child = new FakeAcpChild(spawn, options)),
    readProcessStartTime: async () => 1,
    onEvent: (event: StructuredAgentSessionLifecycleEvent) => lifecycleEvents.push(event)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scripted run reads only these deps
  const children = new AcpStructuredChildren(deps as never)
  let child: FakeAcpChild | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a scripted acquire reads only these fields
  const { session } = await acquireAcpStructuredSession({
    acquire: {
      identity: { sessionId: 'chat-1' },
      fence: 1,
      spawnToken: 'token',
      ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
      events: {
        publish: () => {},
        setActivity: (activity: AgentSessionTurnActivity | null) => {
          activities.push(activity)
        },
        tryAppendTransition: (transition: {
          steps: readonly StructuredAgentSessionTransitionStep[]
        }) => {
          steps.push(...transition.steps)
          return { accepted: true }
        },
        ...(input.written ? { written: input.written } : {})
      }
    },
    deps,
    generation: 'g1',
    abandoned: () => false,
    track: () => {},
    onExit: () => {},
    onConnectionLost: () => {},
    onSettled: (settlement: unknown) => settled.push(settlement),
    forceClose: (id: string, reason: string) => children.stopAfterFailure(id, reason),
    interrupt: (id: string, reason: string, failure?: SubmissionRejectionFact) =>
      children.interrupt(id, reason, failure)
  } as never)
  children.sessions.set('chat-1', session)
  const agent = child!.agent
  const configured: string[] = []
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: {},
      ...(input.initializeMeta ? { _meta: input.initializeMeta } : {})
    })
  )
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: 'agent-1' }))
  agent.on('session/set_config_option', (frame) => {
    const { configId, value } = ConfigOption.parse(frame.params)
    configured.push(value)
    agent.reply(frame, {
      configOptions: [
        {
          id: configId,
          name: 'Mode',
          type: 'select',
          category: 'mode',
          currentValue: value,
          options: []
        }
      ]
    })
  })
  input.script?.(child!)
  const opened = await session.open(new AbortController().signal)
  return {
    session,
    opened,
    child: child!,
    agent,
    botFolder,
    runFolder,
    settled,
    configured,
    steps,
    activities,
    lifecycleEvents
  }
}
