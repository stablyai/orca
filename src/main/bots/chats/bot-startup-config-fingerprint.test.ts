// Guards pre-turn startup-config retirement, symlink-escape safety, and busy-turn deferral for Codex/Copilot bots.
import { chmod, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createStructuredAgentSessionOutgrownRetirement } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-outgrown-retirement'
import {
  createSessionStartupConfigTracker,
  fingerprintBotStartupConfig
} from './bot-startup-config-fingerprint'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead
} from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import { asStub, botLoc, HOME } from './bot-finished-chat-close.test-fixture'

describe('bot startup config fingerprint', () => {
  const dirs: string[] = []
  let rig: QueuedMessageTestRig | undefined

  async function makeDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  afterEach(async () => {
    await rig?.dispose()
    rig = undefined
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('tracks Codex .codex/rules/*.rules and AGENTS.override.md across create, edit, delete, and ignores unrelated files', async () => {
    const home = await makeDir('orca-codex-fp-')
    const empty = await fingerprintBotStartupConfig('codex', home)
    expect(typeof empty).toBe('string')
    expect(empty?.length).toBeGreaterThan(0)
    expect(await fingerprintBotStartupConfig('codex', home)).toBe(empty)

    await writeFile(join(home, 'notes.txt'), 'unrelated\n')
    await mkdir(join(home, '.codex', 'rules'), { recursive: true })
    await writeFile(join(home, '.codex', 'rules', 'readme.txt'), 'not a rules file\n')
    expect(await fingerprintBotStartupConfig('codex', home)).toBe(empty)

    const rulesFile = join(home, '.codex', 'rules', 'orca.rules')
    await writeFile(rulesFile, 'prefix_rule(pattern=["orca"])\n')
    const afterAdd = await fingerprintBotStartupConfig('codex', home)
    expect(afterAdd).not.toBe(empty)
    expect(await fingerprintBotStartupConfig('codex', home)).toBe(afterAdd)

    await writeFile(rulesFile, 'prefix_rule(pattern=["orca", "bot"])\n')
    const afterEdit = await fingerprintBotStartupConfig('codex', home)
    expect(afterEdit).not.toBe(afterAdd)

    const overrideFile = join(home, 'AGENTS.override.md')
    await writeFile(overrideFile, '# Override\n')
    const afterOverride = await fingerprintBotStartupConfig('codex', home)
    expect(afterOverride).not.toBe(afterEdit)

    await unlink(overrideFile)
    expect(await fingerprintBotStartupConfig('codex', home)).toBe(afterEdit)

    await unlink(rulesFile)
    expect(await fingerprintBotStartupConfig('codex', home)).toBe(empty)
  })

  it('tracks Copilot hooks and skills across create, edit, and delete while keeping missing dirs empty', async () => {
    const home = await makeDir('orca-copilot-fp-')
    const empty = await fingerprintBotStartupConfig('copilot', home)
    expect(typeof empty).toBe('string')
    expect(await fingerprintBotStartupConfig('copilot', home)).toBe(empty)

    await mkdir(join(home, '.github', 'hooks'), { recursive: true })
    const hookFile = join(home, '.github', 'hooks', 'pre-tool.json')
    await writeFile(hookFile, '{"hooks":[]}\n')
    const afterHook = await fingerprintBotStartupConfig('copilot', home)
    expect(afterHook).not.toBe(empty)

    await mkdir(join(home, '.github', 'skills', 'deploy'), { recursive: true })
    const skillFile = join(home, '.github', 'skills', 'deploy', 'SKILL.md')
    await writeFile(skillFile, '# Deploy\n')
    const afterSkill = await fingerprintBotStartupConfig('copilot', home)
    expect(afterSkill).not.toBe(afterHook)

    await writeFile(skillFile, '# Deploy v2\n')
    const afterSkillEdit = await fingerprintBotStartupConfig('copilot', home)
    expect(afterSkillEdit).not.toBe(afterSkill)

    await unlink(skillFile)
    expect(await fingerprintBotStartupConfig('copilot', home)).toBe(afterHook)

    await unlink(hookFile)
    expect(await fingerprintBotStartupConfig('copilot', home)).toBe(empty)
  })

  it.skipIf(process.platform === 'win32')(
    'ignores symlinks pointing outside the bot folder',
    async () => {
      const home = await makeDir('orca-symlink-home-')
      const outside = await makeDir('orca-symlink-outside-')
      const secretFile = join(outside, 'secret.rules')
      await writeFile(secretFile, 'v1\n')

      const baselineCodex = await fingerprintBotStartupConfig('codex', home)
      const baselineCopilot = await fingerprintBotStartupConfig('copilot', home)

      await mkdir(join(home, '.codex', 'rules'), { recursive: true })
      await symlink(secretFile, join(home, '.codex', 'rules', 'escape.rules'))
      await mkdir(join(home, '.github', 'hooks'), { recursive: true })
      await symlink(outside, join(home, '.github', 'hooks', 'escape-dir'))

      expect(await fingerprintBotStartupConfig('codex', home)).toBe(baselineCodex)
      expect(await fingerprintBotStartupConfig('copilot', home)).toBe(baselineCopilot)

      await writeFile(secretFile, 'v2-changed\n')
      expect(await fingerprintBotStartupConfig('codex', home)).toBe(baselineCodex)
      expect(await fingerprintBotStartupConfig('copilot', home)).toBe(baselineCopilot)
    }
  )

  it('retires an idle warm child before the next turn on config change, keeps it when unchanged, and never interrupts an active turn', async () => {
    const home = await makeDir('orca-retire-home-')
    const tracker = createSessionStartupConfigTracker()
    await tracker.recordLaunch(HOME, 'codex', home)

    rig = await createQueuedMessageTestRig({
      sessionId: HOME,
      location: botLoc(),
      restartable: true,
      wrapAdapter: (scripted) => ({
        ...scripted,
        acquire: async (request) => {
          await tracker.recordLaunch(request.identity.sessionId, 'codex', home)
          return scripted.acquire(request)
        }
      }),
      hostDeps: {
        launchStartupConfig: {
          changed: (sessionId) => tracker.changed(sessionId),
          forget: (sessionId) => tracker.forget(sessionId)
        }
      }
    })
    const host = rig.host
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(HOME)?.child?.phase).toBe('ready')
    )
    const firstChild = host.collaboratorsForTests().sessions.get(HOME)?.child
    expect(firstChild).toBeTruthy()

    // Turn 1 with unchanged files keeps the exact warm child.
    const id1 = await rig.workingSend({ sessionId: HOME })
    rig
      .providerEvents()
      .appendItem(
        { provider: 'codex', threadId: THREAD, turnId: 'turn-1', ordinal: 0 },
        { kind: 'turn', turnId: 'turn-1', state: 'running' },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await host.flushStreamedEvents(HOME)
    expect(host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(firstChild)

    // Write .codex/rules/orca.rules while Turn 1 is actively running: must NOT interrupt Turn 1.
    await mkdir(join(home, '.codex', 'rules'), { recursive: true })
    await writeFile(join(home, '.codex', 'rules', 'orca.rules'), 'prefix_rule(pattern=["orca"])\n')
    expect(await tracker.changed(HOME)).toBe(true)
    expect(host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(firstChild)
    expect(firstChild?.close).toBeUndefined()

    // Finish Turn 1; the child is now idle.
    await rig.settleAccepted(id1, 'turn-1')
    rig.providerEvents().appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'turn-1', ordinal: 0 },
      {
        kind: 'turn',
        turnId: 'turn-1',
        state: 'completed',
        outcome: 'success',
        completedAt: NOW + 1
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await host.flushStreamedEvents(HOME)
    await eventually(async () => {
      const work = await host.currentWork(HOME)
      expect(work?.working()).toBe(false)
    })

    // Turn 2 on the same Home Chat retires the stale idle child and launches a fresh child.
    const send2 = rig.send('second turn', undefined, { sessionId: HOME })
    await send2.result
    await eventually(() => {
      const current = host.collaboratorsForTests().sessions.get(HOME)?.child
      expect(current).not.toBe(firstChild)
      expect(current?.phase).toBe('ready')
      expect(rig?.dispatch.mock.calls.some(([c]) => c.clientMessageId === send2.id)).toBe(true)
    })
    const secondChild = host.collaboratorsForTests().sessions.get(HOME)?.child
    expect(secondChild).not.toBe(firstChild)

    // Finish Turn 2, then Turn 3 with unchanged rules keeps secondChild warm.
    await rig.settleAccepted(send2.id, 'turn-2')
    await eventually(async () => {
      const work = await host.currentWork(HOME)
      expect(work?.working()).toBe(false)
    })
    const send3 = rig.send('third turn', undefined, { sessionId: HOME })
    await send3.result
    await eventually(() => {
      expect(rig?.dispatch.mock.calls.some(([c]) => c.clientMessageId === send3.id)).toBe(true)
    })
    expect(host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(secondChild)
  })

  it.skipIf(process.platform === 'win32')(
    'records logical directory alias targets before deduplicating already-visited directories',
    async () => {
      const home = await makeDir('orca-alias-fp-')
      await mkdir(join(home, '.github', 'skills', 'a'), { recursive: true })
      await mkdir(join(home, '.github', 'skills', 'b'), { recursive: true })
      await writeFile(join(home, '.github', 'skills', 'a', 'hook.json'), '{"target":"a"}\n')
      await writeFile(join(home, '.github', 'skills', 'b', 'hook.json'), '{"target":"b"}\n')
      await mkdir(join(home, '.copilot'), { recursive: true })

      await symlink(join(home, '.github', 'skills', 'a'), join(home, '.copilot', 'hooks'))
      const fpA = await fingerprintBotStartupConfig('copilot', home)

      await unlink(join(home, '.copilot', 'hooks'))
      await symlink(join(home, '.github', 'skills', 'b'), join(home, '.copilot', 'hooks'))
      const fpB = await fingerprintBotStartupConfig('copilot', home)

      expect(fpA).not.toBeNull()
      expect(fpB).not.toBeNull()
      expect(fpB).not.toBe(fpA)
    }
  )

  it('counts empty directories and extension-filtered files against the traversal budget', async () => {
    const copilotHome = await makeDir('orca-empty-dirs-fp-')
    const hooksDir = join(copilotHome, '.github', 'hooks')
    for (let i = 0; i < 25; i++) {
      const bucket = join(hooksDir, `d${String(i).padStart(2, '0')}`)
      await mkdir(bucket, { recursive: true })
      for (let j = 0; j < 25; j++) {
        await mkdir(join(bucket, `e${String(j).padStart(2, '0')}`), { recursive: true })
      }
    }
    await mkdir(join(hooksDir, 'z_late'), { recursive: true })
    await writeFile(join(hooksDir, 'z_late', 'hook.json'), '{"v":1}\n')
    const emptyBefore = await fingerprintBotStartupConfig('copilot', copilotHome)
    await writeFile(join(hooksDir, 'z_late', 'hook.json'), '{"v":2}\n')
    const emptyAfter = await fingerprintBotStartupConfig('copilot', copilotHome)
    expect(emptyBefore).not.toBeNull()
    expect(emptyAfter).toBe(emptyBefore)

    const codexHome = await makeDir('orca-filtered-files-fp-')
    const rulesDir = join(codexHome, '.codex', 'rules')
    for (let i = 0; i < 25; i++) {
      const bucket = join(rulesDir, `d${String(i).padStart(2, '0')}`)
      await mkdir(bucket, { recursive: true })
      for (let j = 0; j < 25; j++) {
        await writeFile(join(bucket, `f${String(j).padStart(2, '0')}.txt`), 'ignored\n')
      }
    }
    await mkdir(join(rulesDir, 'z_late'), { recursive: true })
    await writeFile(join(rulesDir, 'z_late', 'orca.rules'), 'prefix_rule(pattern=["a"])\n')
    const filteredBefore = await fingerprintBotStartupConfig('codex', codexHome)
    await writeFile(join(rulesDir, 'z_late', 'orca.rules'), 'prefix_rule(pattern=["b"])\n')
    const filteredAfter = await fingerprintBotStartupConfig('codex', codexHome)
    expect(filteredBefore).not.toBeNull()
    expect(filteredAfter).toBe(filteredBefore)
  })

  it('retires reattached kept tracked children without a trusted baseline and never drops baselines on untracked reads', async () => {
    const home = await makeDir('orca-kept-baseline-fp-')
    const tracker = createSessionStartupConfigTracker()
    const keptChild = { id: 'kept-before-restart' }
    const freshChild = { id: 'fresh-after-restart' }

    // A reattached kept Codex/Copilot child has no trusted baseline -> must report changed (retire when idle).
    expect(await tracker.changed(HOME, { provider: 'codex', home }, keptChild)).toBe(true)
    expect(await tracker.changed(HOME, { provider: 'copilot', home }, keptChild)).toBe(true)
    // Untracked providers (e.g. claude) are never retired by startup-config tracking.
    expect(await tracker.changed(HOME, { provider: 'claude', home }, keptChild)).toBe(false)

    // Once a fresh child is bound at real launch, unchanged files report false and later edits report true.
    await tracker.recordLaunch(HOME, 'copilot', home, freshChild)
    expect(await tracker.changed(HOME, { provider: 'copilot', home }, freshChild)).toBe(false)

    await mkdir(join(home, '.github', 'hooks'), { recursive: true })
    await writeFile(join(home, '.github', 'hooks', 'pre.json'), '{"v":1}\n')
    expect(await tracker.changed(HOME, { provider: 'copilot', home }, freshChild)).toBe(true)
    // Replacing with a new child instance without binding still reports changed until bound.
    expect(await tracker.changed(HOME, { provider: 'copilot', home }, { id: 'other' })).toBe(true)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps checking after a failed launch capture and triggers idle retirement on first successful read',
    async () => {
      const home = await makeDir('orca-failed-capture-fp-')
      const rulesDir = join(home, '.codex', 'rules')
      await mkdir(rulesDir, { recursive: true })
      await writeFile(join(rulesDir, 'orca.rules'), 'prefix_rule(pattern=["a"])\n')

      const tracker = createSessionStartupConfigTracker()
      const childWithFailedCapture = { id: 'failed-launch-capture' }
      await chmod(rulesDir, 0o000)
      try {
        await tracker.capturePendingLaunch(HOME, 'codex', home)
        await tracker.bindChildLaunch(HOME, childWithFailedCapture, { provider: 'codex', home })

        // While the filesystem still fails, changed() stays false to avoid crash-loop retirement.
        expect(
          await tracker.changed(HOME, { provider: 'codex', home }, childWithFailedCapture)
        ).toBe(false)
      } finally {
        await chmod(rulesDir, 0o700)
      }

      // After recovery and a startup edit, the first successful read triggers idle retirement
      // rather than adopting the post-recovery scan as baseline for the already-running child.
      await writeFile(join(rulesDir, 'orca.rules'), 'prefix_rule(pattern=["b"])\n')
      expect(await tracker.changed(HOME, { provider: 'codex', home }, childWithFailedCapture)).toBe(
        true
      )
      expect(await tracker.changed(HOME, { provider: 'codex', home }, childWithFailedCapture)).toBe(
        true
      )

      // Once the replacement child launches after recovery, it records a valid baseline.
      const replacementChild = { id: 'replacement-after-recovery' }
      await tracker.capturePendingLaunch(HOME, 'codex', home)
      await tracker.bindChildLaunch(HOME, replacementChild, { provider: 'codex', home })
      expect(await tracker.changed(HOME, { provider: 'codex', home }, replacementChild)).toBe(false)
    }
  )

  it('does not overwrite a warm source child startup-config baseline during a conversation copy readLaunch', async () => {
    const home = await makeDir('orca-copy-read-fp-')
    const tracker = createSessionStartupConfigTracker()
    const location = botLoc()
    const record = asStub<AgentSessionRecord>({
      sessionId: HOME,
      provider: 'codex',
      location,
      launchDirectory: home,
      accountHome: { variable: 'CODEX_HOME', path: home },
      providerHandleChain: [],
      createdAt: NOW,
      updatedAt: NOW,
      currentFence: 1
    })
    const sources = {
      store: {
        pinLaunchDirectory: async () => record,
        selectWritableRecord: () => ({ kind: 'writable' as const, record }),
        requireWritableRecord: () => record
      },
      resolveWorkspacePath: async () => home,
      resolveBaseEnvironment: async () => ({}),
      resolveAgentEnvironment: async () => ({}),
      captureLaunchStartupConfig: async () => {
        await tracker.capturePendingLaunch(HOME, 'codex', home)
      },
      prepareLaunch: async () => {},
      logger: { warn: () => {} }
    }
    const part = async () => ({
      launch: {},
      env: {},
      inheritedEnvToDelete: []
    })
    const identity = {
      sessionId: HOME,
      workspaceId: location.workspaceId,
      hostId: location.executionHostId,
      agent: 'codex' as const,
      providerHandle: null
    }

    // Real child launch captures pre-spawn baseline and binds it to warmChild.
    const resolveLaunch = composeStructuredLaunch(CODEX_STRUCTURED_AGENT, sources, part)
    await resolveLaunch({ identity, spawnToken: 'spawn-1' })
    const warmChild = { id: 'warm-child' }
    await tracker.bindChildLaunch(HOME, warmChild, { provider: 'codex', home })
    expect(await tracker.changed(HOME, { provider: 'codex', home }, warmChild)).toBe(false)

    // Modify .codex/rules after warmChild launched.
    await mkdir(join(home, '.codex', 'rules'), { recursive: true })
    await writeFile(join(home, '.codex', 'rules', 'orca.rules'), 'prefix_rule(pattern=["orca"])\n')

    // Conversation copy calls readLaunch -> composeStructuredLaunchRead: MUST NOT overwrite warmChild baseline.
    const readLaunch = composeStructuredLaunchRead(CODEX_STRUCTURED_AGENT, sources, part)
    await readLaunch(identity)

    expect(await tracker.changed(HOME, { provider: 'codex', home }, warmChild)).toBe(true)
  })

  it('does not retire a reattached child for startup-config changes when keptLaunchOutgrown returns false or pending', async () => {
    let keptVerdict: boolean | 'pending' | undefined = false
    let configChanged = true
    rig = await createQueuedMessageTestRig({
      sessionId: HOME,
      location: botLoc(),
      restartable: true,
      wrapAdapter: (scripted) => ({
        ...scripted,
        keptLaunchOutgrown: async () => keptVerdict
      }),
      hostDeps: {
        launchStartupConfig: {
          bindChildLaunch: () => {
            configChanged = false
            keptVerdict = undefined
          },
          changed: async () => configChanged,
          forget: () => {}
        }
      }
    })
    const host = rig.host
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(HOME)?.child?.phase).toBe('ready')
    )
    const firstChild = host.collaboratorsForTests().sessions.get(HOME)?.child
    expect(firstChild).toBeTruthy()
    configChanged = true

    // Direct check on outgrown retirement: false and 'pending' must both refuse retirement.
    const stopped: string[] = []
    const retire = createStructuredAgentSessionOutgrownRetirement({
      deps: host.deps,
      sessions: host.collaboratorsForTests().sessions,
      retainedWork: () => ({
        currentWork: async () => ({
          kind: 'child-work' as const,
          working: false,
          activeTurn: false,
          actionablePrompt: false,
          newestTurnCompletedAt: undefined
        }),
        childWorkOpen: () => false,
        providerHoldsDispatch: () => false,
        childWork: () => []
      }),
      readStopping: async () => false,
      stopOutgrownAgent: async (sessionId) => {
        stopped.push(sessionId)
      }
    })
    keptVerdict = false
    expect(await retire(HOME, undefined, undefined)).toBe('current')
    expect(stopped).toEqual([])
    keptVerdict = 'pending'
    expect(await retire(HOME, undefined, undefined)).toBe('current')
    expect(stopped).toEqual([])

    // End-to-end delivery check: keptLaunchOutgrown === false returns 'not-due' and keeps firstChild.
    keptVerdict = false
    const send1 = rig.send('deliver while replay unacked', undefined, { sessionId: HOME })
    await send1.result
    await eventually(() => {
      expect(rig?.dispatch.mock.calls.some(([c]) => c.clientMessageId === send1.id)).toBe(true)
    })
    expect(host.collaboratorsForTests().sessions.get(HOME)?.child).toBe(firstChild)
    await rig.settleAccepted(send1.id, 'turn-unacked')
    await eventually(async () => {
      const work = await host.currentWork(HOME)
      expect(work?.working()).toBe(false)
    })

    // Once keptLaunchOutgrown allows retirement (true), the next idle send retires firstChild.
    keptVerdict = true
    const send2 = rig.send('deliver once replay durable', undefined, { sessionId: HOME })
    await send2.result
    await eventually(() => {
      const current = host.collaboratorsForTests().sessions.get(HOME)?.child
      expect(current).not.toBeNull()
      expect(current).not.toBe(firstChild)
      expect(current?.phase).toBe('ready')
      expect(rig?.dispatch.mock.calls.some(([c]) => c.clientMessageId === send2.id)).toBe(true)
    })

    // Undefined also allows retirement on a subsequent idle turn when startup config changes again.
    const secondChild = host.collaboratorsForTests().sessions.get(HOME)?.child
    await rig.settleAccepted(send2.id, 'turn-after-true')
    await eventually(async () => {
      const work = await host.currentWork(HOME)
      expect(work?.working()).toBe(false)
    })
    keptVerdict = undefined
    configChanged = true
    const send3 = rig.send('deliver with undefined verdict', undefined, { sessionId: HOME })
    await send3.result
    await eventually(() => {
      const current = host.collaboratorsForTests().sessions.get(HOME)?.child
      expect(current).not.toBeNull()
      expect(current).not.toBe(secondChild)
      expect(current?.phase).toBe('ready')
    })
  })
})
