import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { OrcaUninstallPlan } from '../../shared/uninstall/orca-uninstall-types'
import { type OrcaUninstallHost, runOrcaUninstallStep } from './orca-uninstall-cleanup'
import { describeOrcaUninstallPath } from './orca-uninstall-path-display'

it('keeps a new marked extension of an already approved agent on uninstall retry', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'orca-uninstall-'))
  const extensions = join(homeDir, '.pi', 'agent', 'extensions')
  const approved = join(extensions, 'orca-prefill.ts')
  const added = join(extensions, 'orca-agent-status.ts')
  const marker = '// @orca-managed-pi-extension'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the hook step uses this host.
  const host = {
    homeDir,
    userDataPath: join(homeDir, 'data'),
    identity: { otherOrcaBuildName: null },
    disableAgentStatusHooks: async () => {}
  } as OrcaUninstallHost
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan contains only a failed agent removal.
  const plan = {
    agents: [
      {
        agent: 'pi',
        paths: [describeOrcaUninstallPath(approved, host)],
        state: 'error',
        detail: null
      }
    ]
  } as OrcaUninstallPlan
  try {
    await mkdir(extensions, { recursive: true })
    await writeFile(approved, marker)
    await writeFile(added, marker)
    const result = await runOrcaUninstallStep(plan, 'agent-hooks', host, ['pi'])
    expect(result.agents[0]).toMatchObject({ state: 'error', targetChange: 'hook-paths' })
    expect(await readFile(added, 'utf8')).toBe(marker)
    await rm(added)
    const retry = await runOrcaUninstallStep(result, 'agent-hooks', host, ['pi'])
    expect(retry.agents[0].state).toBe('removed')
    expect(retry.agents[0].targetChange).toBeUndefined()
    await expect(readFile(approved)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(homeDir, { recursive: true, force: true })
  }
})
