import { stat } from 'node:fs/promises'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { resolveConsent } from '../../../telemetry/consent'
import { checkCodexRolloutStillIdleInGoneFolder } from './codex-rollout-last-cwd'
import {
  goneFolderKey,
  goneFolderOf,
  type GoneFolder,
  type ListedFolders
} from './deleted-workspace-folders'
import type { OtherAgentTarget } from './deleted-workspace-other-agents'
import type { GoneFolderGroupKeptCounts } from './gone-workspace-folder-groups'
import { isChatStillIdleInGoneFolder } from './transcript-last-cwd'


export async function isLegacyTargetEligible(
  target: OtherAgentTarget,
  folderKey: string,
  stillGone: () => Promise<boolean>,
  kept: { idleGrace: number; resumedElsewhere: number; unreadable: number },
  groupKept: GoneFolderGroupKeptCounts,
  removedAt?: number
): Promise<boolean> {
  if (removedAt !== undefined) {
    const listedMs = target.modifiedAt ? Date.parse(target.modifiedAt) : Number.NaN
    if (Number.isFinite(listedMs) && listedMs > removedAt) {
      kept.idleGrace += 1
      return false
    }
    const stats = await stat(target.filePath).catch(() => null)
    if (!stats) {
      kept.unreadable += 1
      return false
    }
    if (stats.mtimeMs > removedAt) {
      kept.idleGrace += 1
      return false
    }
  }
  const verdict =
    target.agent === 'codex'
      ? await checkCodexRolloutStillIdleInGoneFolder(target.filePath, folderKey, Date.now())
      : (await isChatStillIdleInGoneFolder(target.filePath, folderKey, Date.now()))
        ? 'eligible'
        : 'resumedElsewhere'
  if (verdict !== 'eligible') {
    kept[verdict] += 1
    return false
  }
  if (!(await stillGone())) {
    groupKept.stillAllowedFalse += 1
    return false
  }
  return true
}

export async function countOtherAgentsInGoneFolders(
  cwds: readonly string[],
  parentIds: ReadonlySet<string>,
  listed: ListedFolders,
  settings: Pick<GlobalSettings, 'telemetry'>,
  resumed: boolean,
  signal?: AbortSignal,
  tombstoneKeys?: ReadonlyMap<string, number>
): Promise<number> {
  if (
    cwds.length === 0 ||
    resumed ||
    signal?.aborted ||
    resolveConsent(settings).effective !== 'enabled'
  ) {
    return 0
  }
  let count = 0
  const goneByPath = new Map<string, Promise<GoneFolder | null>>()
  for (const cwd of cwds) {
    if (signal?.aborted) {
      break
    }
    const pending = goneByPath.get(cwd) ?? goneFolderOf(cwd)
    goneByPath.set(cwd, pending)
    const folder = await pending
    if (!folder) {
      continue
    }
    const key = goneFolderKey(folder)
    if (
      (parentIds.has(folder.ancestorId) || Boolean(tombstoneKeys?.has(key))) &&
      !listed.claims.has(key)
    ) {
      count += 1
    }
  }
  return count
}
