// Guards pre-turn startup-config retirement, symlink-escape safety, and busy-turn deferral for Codex/Copilot bots.
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
import {
  createSessionStartupConfigTracker,
  fingerprintBotStartupConfig
} from './bot-startup-config-fingerprint'
import { botLoc, HOME } from './bot-finished-chat-close.test-fixture'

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
})
