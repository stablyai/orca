import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../bots/bot.test-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { confinedFolderWatch } from './files-bot-folder-read'

it('ends a teammate’s watch whose connection closed while its folder was being checked', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bot-folder-watch-'))
  try {
    const runtime = new OrcaRuntimeService()
    vi.spyOn(runtime.bots, 'list').mockReturnValue([
      makeTestBot({ id: 'bot', folderWorkspaceId: 'home' })
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only the folder's path and host.
    vi.spyOn(runtime, 'resolveRuntimeFileTarget').mockResolvedValue({
      worktree: { path: home },
      executionHostId: 'local'
    } as Awaited<ReturnType<OrcaRuntimeService['resolveRuntimeFileTarget']>>)
    const watchUntil = (signal: AbortSignal) =>
      confinedFolderWatch(
        { worktree: `id:${folderWorkspaceKey('home')}` },
        { runtime, callerScope: { kind: 'bot-share', botId: 'bot', accountId: 'acct' }, signal },
        () => {}
      )
    expect((await watchUntil(new AbortController().signal)).signal?.aborted).toBe(false)

    const connection = new AbortController()
    const watching = watchUntil(connection.signal)
    connection.abort()
    expect((await watching).signal?.aborted).toBe(true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
