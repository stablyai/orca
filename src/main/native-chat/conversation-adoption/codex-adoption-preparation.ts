import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { NativeCodexResumePreparation } from '../../codex/history/resume/codex-ai-vault-session-resume'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import type { StructuredAgentSessionAdoption } from './structured-agent-session-history-adoption'
import { admitTranscriptPath } from '../transcript-discovery/transcript-path-admission'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { indexedCodexAdoptionPath } from './codex-indexed-adoption'

export async function prepareCodexAdoption(
  source: StructuredAgentSessionAdoption,
  providerSessionId: string,
  prepare: NativeCodexResumePreparation | undefined,
  recognizedHomes: readonly AgentSessionAccountHome[]
): Promise<StructuredAgentSessionAdoption> {
  if (!isLegacyAgentSessionAccountHome(source.accountHome)) {
    return source
  }
  const { transcriptPath, hasParent } = await indexedCodexAdoptionPath(
    source.accountHome.path,
    providerSessionId,
    source.transcriptPath
  )
  if (!prepare) {
    return { ...source, transcriptPath }
  }
  const nativeSystemHomePath = getSystemCodexHomePath()
  const result = await prepare(
    {
      agent: 'codex',
      sessionId: providerSessionId,
      filePath: transcriptPath,
      codexHome: source.accountHome.path,
      executionHostId: 'local'
    },
    nativeSystemHomePath
  )
  const home = result.useRealCodexHome ? nativeSystemHomePath : result.substituteCodexHome
  if (
    !home ||
    normalizeRuntimePathForComparison(home) ===
      normalizeRuntimePathForComparison(source.accountHome.path)
  ) {
    return { ...source, transcriptPath }
  }
  if (
    !result.useRealCodexHome &&
    !recognizedHomes.some(
      (candidate) =>
        isLegacyAgentSessionAccountHome(candidate) &&
        normalizeRuntimePathForComparison(candidate.path) ===
          normalizeRuntimePathForComparison(home)
    )
  ) {
    throw new Error('The prepared conversation account is not recognized on this host.')
  }
  const original = await admitTranscriptPath(
    join(source.accountHome.path, 'sessions'),
    transcriptPath
  )
  if (!original?.relativePath) {
    throw new Error('The conversation path could not be verified.')
  }
  const prepared = await admitTranscriptPath(
    join(home, 'sessions'),
    join(home, 'sessions', original.relativePath)
  )
  if (!prepared || !(await stat(prepared.path)).isFile()) {
    throw new Error('The prepared conversation history is unavailable.')
  }
  return {
    accountHome: { variable: 'CODEX_HOME', path: home },
    transcriptPath: prepared.path,
    ...(hasParent ? { importSource: { accountHome: source.accountHome, transcriptPath } } : {})
  }
}
