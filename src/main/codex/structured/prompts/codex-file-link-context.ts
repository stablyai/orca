import { randomUUID } from 'node:crypto'
import { compareAppVersions } from '../../../../shared/app-lifecycle/identity/app-version'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'

export const CODEX_FILE_LINK_CONTEXT = {
  orca_file_links: {
    kind: 'application',
    value:
      'For Markdown links to local files on the execution host, use absolute file: URIs. ' +
      'For example, use [Report](file:///tmp/report.png) on macOS/Linux or ' +
      '[Report](file:///D:/workspace/report.png) on Windows. Keep the Windows drive letter, ' +
      'use forward slashes as separators, and percent-encode special filename characters ' +
      'such as spaces, #, and %. Do not use sandbox: for host files.'
  }
} as const

export class CodexFileLinkContext {
  private lastCompactionId: string | undefined
  private revision = 0
  private readonly refreshAfterCompaction: boolean
  private readonly key: string

  constructor(version: string | undefined, reusedServer = false) {
    // Codex 0.171 started retaining active additional context through compaction (codex#61390).
    this.refreshAfterCompaction =
      version === undefined || compareAppVersions(version, '0.171.0') < 0
    // A kept server may still deduplicate keys from a prior acquisition, even after compaction.
    this.key =
      this.refreshAfterCompaction && reusedServer
        ? `orca_file_links_${randomUUID()}`
        : 'orca_file_links'
  }

  compacted(itemId: string): void {
    if (this.refreshAfterCompaction && this.lastCompactionId !== itemId) {
      this.lastCompactionId = itemId
      this.revision++
    }
  }

  entries(): Readonly<Record<string, (typeof CODEX_FILE_LINK_CONTEXT)['orca_file_links']>> {
    // Older servers drop the message but keep deduplicating its old key.
    const key = this.revision === 0 ? this.key : `${this.key}_${this.revision}`
    return { [key]: CODEX_FILE_LINK_CONTEXT.orca_file_links }
  }
}

export function codexFileLinkContextForThread(
  launch: Pick<
    CodexStructuredLaunch,
    'resumeFileLinkGuidance' | 'developerInstructions' | 'readOnly' | 'codexVersion'
  >,
  freshThread: boolean,
  reusedServer: boolean
): CodexFileLinkContext | undefined {
  return (freshThread || launch.resumeFileLinkGuidance) &&
    !launch.developerInstructions &&
    !launch.readOnly
    ? new CodexFileLinkContext(launch.codexVersion, !freshThread && reusedServer)
    : undefined
}
