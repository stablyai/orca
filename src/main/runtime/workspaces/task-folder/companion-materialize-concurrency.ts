import fs from 'node:fs/promises'
import path from 'node:path'
import { GENERAL_CAP } from '../../../../shared/git/admission/git-admission-state'
import { parseOrcaYaml } from '../../../../shared/workspace-setup/orca-yaml'

/** Members created at once: the project root's `worktree.memberConcurrency`, else the general Git admission cap. */
export async function resolveCompanionMaterializeConcurrency(
  anchorSourcePath: string
): Promise<number> {
  const raw = await fs.readFile(path.join(anchorSourcePath, 'orca.yaml'), 'utf8').catch(() => null)
  // Why GENERAL_CAP: each hook holds an admission slot while it runs, so going higher only queues.
  return (raw === null ? undefined : parseOrcaYaml(raw)?.worktree?.memberConcurrency) ?? GENERAL_CAP
}
