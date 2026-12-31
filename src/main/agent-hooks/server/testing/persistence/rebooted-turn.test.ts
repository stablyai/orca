import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../system/system-boot', () => ({ currentSystemBootId: () => 'boot-one' }))

async function run(
  userDataPath: string,
  act: (server: AgentHookServer) => Promise<void> | void
): Promise<void> {
  const server = new AgentHookServer()
  try {
    await server.start({ userDataPath, env: 'production' })
    await act(server)
  } finally {
    server.stop()
  }
}

it('preserves a turn across a same-boot relaunch and spends it durably on the first reboot', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-reboot-'))
  const session = '11111111-1111-4111-8111-111111111112'
  try {
    await run(userDataPath, async (server) => {
      await postHookEvent(
        server,
        buildBody({
          hook_event_name: 'UserPromptSubmit',
          prompt: 'Review changes',
          session_id: session
        }),
        '/hook/codex'
      )
      expect(server.flushStatusPersistSync()).toBe(true)
    })
    await run(userDataPath, (server) => {
      expect(server.takeRebootedTurns('boot-one')).toEqual([])
    })
    await run(userDataPath, (server) => {
      expect(server.takeRebootedTurns('boot-two')).toMatchObject([
        { providerSession: { id: session }, payload: { state: 'working' } }
      ])
    })
    await run(userDataPath, (server) => {
      expect(server.takeRebootedTurns('boot-two')).toEqual([])
    })
  } finally {
    rmSync(userDataPath, { recursive: true, force: true })
  }
})

it('keeps a restored Pi turn unconfirmed when the user only types', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-restored-pi-'))
  try {
    await run(userDataPath, async (server) => {
      await postHookEvent(server, buildBody({ hook_event_name: 'agent_start' }), '/hook/pi')
      expect(server.getStatusSnapshot()).toMatchObject([{ agentType: 'pi', state: 'working' }])
      expect(server.flushStatusPersistSync()).toBe(true)
    })
    await run(userDataPath, async (server) => {
      await postHookEvent(
        server,
        buildBody({ hook_event_name: 'composer_draft', composer_draft: true }),
        '/hook/pi'
      )
      expect(server.getStatusSnapshot()).toMatchObject([
        { agentType: 'pi', state: 'working', restoredUnconfirmed: true }
      ])
    })
  } finally {
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
