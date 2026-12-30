import { stat } from 'node:fs/promises'
import { verifiedCodexHistorySources } from '../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { readCodexMarkdownTurns } from './codex-markdown-turns'
import { importedOpenCodeTail } from './imported-opencode-tail'
import { extname, resolve } from 'node:path'
import { forEachSessionFile } from '../discovery/session-scanner-discovery'
import {
  SESSION_FILE_ID_LAYOUTS,
  type SessionIdLookupAgent
} from '../../native-chat/transcript-discovery/session-file-id-layouts'
import { isDeepStrictEqual } from 'node:util'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { decodePersistedAgentSessionProviderHandleChain } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isAiVaultAgent, isBuiltInAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { formatConversationMarkdown } from '#shared/native-chat/transcript/conversation-markdown'
import { withoutInheritedClaudeConfigDir } from '../../claude/structured/launch/claude-config-dir-pin'
import type { StructuredAgentSessionHostDeps } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { readLegacyTranscriptItems } from '../../native-chat/agent-session-journal/history-import/journal-legacy-import'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { incompleteConversation } from './conversation-markdown-sink'
import { readMessageGraph, readSessionConversationMarkdown } from './session-conversation-markdown'

function hasSessionFileLayout(agent: string): agent is SessionIdLookupAgent {
  return Object.hasOwn(SESSION_FILE_ID_LAYOUTS, agent)
}

export async function recoverImportedMarkdown(
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'resolveLaunchEnv' | 'resolveWorkspacePath'>,
  sessionId: string,
  items: AgentJournalRenderItem[],
  signal?: AbortSignal
): Promise<string> {
  const identity = parseAgentJournalItemKey(items[0]?.itemId ?? '')
  if (!identity || identity.provider === 'orca') {
    return incompleteConversation()
  }
  const agent = identity.provider === 'legacy' ? identity.agent : identity.provider
  const importId = identity.provider === 'codex' ? identity.threadId : identity.sessionId
  const record = deps.store.getRecord(sessionId)
  const metadata = structuredAgentRuntimeMetadata(agent)
  const importer = metadata?.transcriptImport
  if (!record || !isAiVaultAgent(agent) || !metadata || !importer) {
    return incompleteConversation()
  }

  // A switch discards the old account binding once the handoff is consumed. A matching suffix alone cannot restore it.
  const prior = record.providerHandoff
  const previous =
    prior?.fromProvider === agent && prior.previousAccountHome && prior.previousHandleChain
  const accountHome = previous ? prior.previousAccountHome : record.accountHome
  const chain = previous
    ? decodePersistedAgentSessionProviderHandleChain(previous)
    : record.providerHandleChain
  const link = chain?.find(
    ({ handle, origin }) =>
      origin === 'adopted' && handle.agent === agent && handle.nativeId === importId
  )
  if (!link || !accountHome || (!previous && record.providerSwitchedAtFence !== undefined)) {
    return incompleteConversation()
  }
  const env = {
    ...(agent === 'claude' ? withoutInheritedClaudeConfigDir(process.env) : process.env),
    ...(await deps.resolveLaunchEnv?.(agent))
  }
  const store = importer.conversationStore({ accountHome, launchEnv: env })
  const workspaceCwd =
    record.launchDirectory ?? (await deps.resolveWorkspacePath?.(record.location.workspaceId))
  if (!store || !workspaceCwd) {
    return incompleteConversation()
  }
  const providerSessionId = metadata.sessionHistory.rowSessionId(link)
  const candidate = importer.handleNamesTranscript
    ? link.handle.nativeId
    : await importer.findTranscript({
        providerSessionId,
        store,
        workspaceCwd,
        launchEnv: env,
        strictErrors: true
      })
  const path =
    candidate && (await importer.admitTranscriptPath({ store, transcriptPath: candidate }))
  if (!path) {
    return incompleteConversation()
  }
  // Adoption can prefer the first hit in a cwd bucket. For export a second copy with the same
  // provider ID could have a different, already evicted prefix.
  if (!importer.handleNamesTranscript && resolve(store) !== resolve(path)) {
    const layoutAgent = agent === 'pi' ? 'omp' : agent
    if (!hasSessionFileLayout(layoutAgent)) {
      return incompleteConversation()
    }
    const layout = SESSION_FILE_ID_LAYOUTS[layoutAgent]
    let matches = 0
    await forEachSessionFile(
      store,
      agent,
      [],
      {
        extensions: new Set([extname(path), '.zst']),
        filePredicate: (file) =>
          layout.fileMatchesId(file.replace(/\.zst$/, ''), providerSessionId),
        directoryPredicate: (name, depth) =>
          layout.directoryPredicate?.(name, depth, (id) => id === providerSessionId) ?? true,
        strictErrors: true,
        signal
      },
      (file) => {
        if (++matches > 1 || resolve(file) !== resolve(path)) {
          incompleteConversation()
        }
      }
    )
    if (matches !== 1) {
      return incompleteConversation()
    }
  }
  const before = await stat(path)
  if (
    isBuiltInAiVaultAgent(agent) &&
    (agent === 'opencode' || agent === 'opencode2' || agent === 'zcode')
  ) {
    const { validateAdoptedOpenCodeSource } =
      await import('../../native-chat/agent-session-journal/history-import/adopted-transcript-source')
    const cwd = await validateAdoptedOpenCodeSource(
      path,
      { providerSessionId, workspaceCwd },
      signal,
      agent === 'zcode' ? agent : undefined
    )
    const tail = importedOpenCodeTail()
    for (const { itemId, body } of items.toReversed()) {
      const key = parseAgentJournalItemKey(itemId)
      if (key?.provider !== 'legacy' || key.agent !== agent || key.sessionId !== importId) {
        return incompleteConversation()
      }
      tail.add(key.recordId, body)
    }
    const { readSqliteConversationMarkdownForHost } =
      await import('../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn')
    const markdown = await readSqliteConversationMarkdownForHost(
      {
        dbPath: path,
        sessionId: providerSessionId,
        agent: agent === 'opencode' ? undefined : agent,
        imported: { cwd, ...tail.finish() }
      },
      signal
    )
    const after = await stat(path)
    if (before.dev !== after.dev || before.ino !== after.ino) {
      return incompleteConversation()
    }
    return markdown
  }
  const codexSources =
    agent === 'codex' ? await verifiedCodexHistorySources(path, [store]) : undefined
  const prepared = await readLegacyTranscriptItems({
    agent,
    sessionId: importId,
    options: {
      filePath: path,
      codexSources,
      requestedPiItems: agent === 'pi' ? new Set(items.map((item) => item.itemId)) : undefined,
      signal,
      source: { providerSessionId, workspaceCwd, conversationStore: store }
    }
  })
  if (!prepared.ok) {
    return incompleteConversation()
  }
  const messages = prepared.items.filter(
    (row) => row.body.kind === 'message' && row.agentId === undefined
  )
  const positions = new Map(
    messages.map((row, index) => [agentJournalItemKey(row.identity), index])
  )
  let last = -1
  for (const item of items) {
    const at = positions.get(item.itemId)
    const body = at === undefined ? undefined : messages[at]?.body
    // Pi presents a compaction summary before the older messages it kept.
    const summary = agent === 'pi' && item.body.kind === 'message' && item.body.role === 'system'
    if (at === undefined || (!summary && at <= last) || !body) {
      return incompleteConversation()
    }
    // Older OMP decoders trimmed text blocks before storing the imported presentation.
    if (
      !isDeepStrictEqual(item.body, body) &&
      ((agent !== 'omp' && agent !== 'pi') ||
        body.kind !== 'message' ||
        !isDeepStrictEqual(item.body, {
          ...body,
          blocks: body.blocks.map((block) =>
            block.type === 'text' ? { ...block, text: block.text.trim() } : block
          )
        }))
    ) {
      return incompleteConversation()
    }
    if (!summary) {
      last = at
    }
  }
  let markdown: string
  if (agent === 'omp' || agent === 'pi') {
    const tip = (agent === 'pi' ? messages.at(-1) : messages[last])?.identity
    if (tip?.provider !== 'legacy') {
      return incompleteConversation()
    }
    const selected = agent !== 'pi' && last === messages.length - 1 ? undefined : tip.recordId
    const ancestors =
      agent === 'pi'
        ? new Set(
            messages.flatMap(({ identity }) =>
              identity.provider === 'legacy' ? [identity.recordId] : []
            )
          )
        : undefined
    markdown = formatConversationMarkdown(
      await readMessageGraph(path, providerSessionId, selected, ancestors)
    )
  } else {
    // A later provider suffix is also journaled. Without its exact import boundary copying both would duplicate turns.
    if (last !== messages.length - 1) {
      return incompleteConversation()
    }
    markdown = codexSources
      ? formatConversationMarkdown(await readCodexMarkdownTurns(path, [store], codexSources))
      : await readSessionConversationMarkdown(
          { agent, sessionId: providerSessionId, filePath: path },
          [store]
        )
  }
  const after = await stat(path)
  await codexSources?.verify()
  if (before.ino !== after.ino || before.size !== after.size || before.ctimeMs !== after.ctimeMs) {
    return incompleteConversation()
  }
  return markdown
}
