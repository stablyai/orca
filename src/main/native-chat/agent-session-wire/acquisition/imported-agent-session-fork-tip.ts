import { parseAgentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  findAntigravityTranscriptSource,
  revalidateAntigravitySourceStamp
} from '../../../antigravity/antigravity-transcript-source-discovery'
import { prepareAntigravityImport } from '../../agent-session-journal/history-import/journal-antigravity-import'
import { prepareLegacyTranscriptImport } from '../../agent-session-journal/history-import/journal-legacy-import'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from '../../agent-session-journal/history-import/journal-transcript-import-limits'
import { resolveStructuredAgentSessionAdoptionForCreate } from '../../../runtime/agent-session/ownership/structured-agent-session-create-adoption'
import { structuredAgentRuntimeMetadata } from '../../../runtime/agent-session/installation/structured-agent-runtime-metadata'

const ANTIGRAVITY_FORK_TIP_DEADLINE_MS = 10_000

/** An imported root has no hosted turn receipt; ask the same pinned native history importer. */
export async function importedAgentSessionForkTipSettled(input: {
  record: AgentSessionRecord
  providerSessionId: string
  selectedItemId: string
  workspaceCwd: string
  launchEnv: NodeJS.ProcessEnv
}): Promise<boolean> {
  const identity = parseAgentJournalItemKey(input.selectedItemId)
  const metadata = structuredAgentRuntimeMetadata(input.record.provider)
  if (
    identity?.provider !== 'legacy' ||
    identity.sessionId !== input.providerSessionId ||
    !metadata?.transcriptImport
  ) {
    return false
  }
  if (input.record.provider === 'antigravity') {
    const signal = AbortSignal.timeout(ANTIGRAVITY_FORK_TIP_DEADLINE_MS)
    const found = await findAntigravityTranscriptSource(
      input.record,
      input.providerSessionId,
      signal
    ).catch(() => ({ kind: 'missing' as const }))
    if (found.kind !== 'found') {
      return false
    }
    const { source } = found
    const imported = await prepareAntigravityImport(
      input.providerSessionId,
      {
        filePaths: source.files,
        signal,
        validate: async () => {
          if ((await revalidateAntigravitySourceStamp(source, signal)) !== source.stamp) {
            throw new Error('Antigravity transcript changed while checking fork tip')
          }
        }
      },
      LEGACY_IMPORT_BLOCK_LIMITS,
      MAX_LEGACY_IMPORT_RETAINED_BYTES
    )
    return imported.ok && Boolean(imported.forkTipItemIds?.includes(input.selectedItemId))
  }
  const source = await resolveStructuredAgentSessionAdoptionForCreate({
    settings: {},
    agent: input.record.provider,
    transcriptImport: {
      ...metadata.transcriptImport,
      accountHomeCandidates: () => [input.record.accountHome]
    },
    providerSessionId: input.providerSessionId,
    selectedAccountHome: input.record.accountHome,
    workspaceCwd: input.workspaceCwd,
    launchEnv: input.launchEnv
  })
  const imported = await prepareLegacyTranscriptImport({
    agent: input.record.provider,
    sessionId: input.providerSessionId,
    options: { filePath: source.transcriptPath }
  })
  return imported.ok && Boolean(imported.forkTipItemIds?.includes(input.selectedItemId))
}
