import { useCallback, useEffect, useRef, useState } from 'react'
import { readModelMenuCatalog } from '@/runtime/native-chat/model-catalogs/model-menu-catalog-read'
import { useAppStore } from '@/store/index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { discoverRuntimeCommitMessageModels } from '@/runtime/source-control/git/runtime-git-generation-client'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { resolveWorktreeModelDiscoveryRuntime } from '../../../native-chat/session/options/catalog/native-chat-session-option-discovery'
import { getCommitMessageAgentCapability } from '../../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import {
  getDefaultSourceControlAiSettings,
  normalizeSourceControlAiSettings
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  getDiscoveredModels,
  savedDiscoveredModels,
  withDiscoveredModels
} from '../../../../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import type { SourceControlAiSettingsPatch } from '../../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'

// One listing per host and agent at a time, however many cards open their picker.
const pending = new Map<string, Promise<void>>()

/** This machine is asked directly; a repository's host is asked through one of its worktrees. */
function discoveryContext(hostKey: string, repoId: string | undefined): RuntimeGitContext | null {
  const state = useAppStore.getState()
  if (hostKey === LOCAL_COMMIT_MESSAGE_HOST_KEY) {
    // Text generation validates native and WSL repositories against one local catalog, so a local
    // repo card refreshes that catalog with the same native request as the global card.
    return { target: { kind: 'local' }, prefs: state.settings, worktreeId: null, worktreePath: '' }
  }
  const worktree = repoId ? selectWorktreesByRepo(state)[repoId]?.[0] : undefined
  return worktree ? resolveWorktreeModelDiscoveryRuntime(state, worktree.id) : null
}

const LISTING_RENEW_MS = 60 * 60 * 1000

function listTextModels(
  agent: TuiAgent,
  hostKey: string,
  context: RuntimeGitContext,
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
): Promise<void> {
  return discoverRuntimeCommitMessageModels(context, agent)
    .then((result) => {
      const settings = useAppStore.getState().settings
      if (!result.success || !result.models.length || !settings) {
        return
      }
      const source = normalizeSourceControlAiSettings(
        settings.sourceControlAi,
        settings.commitMessageAi
      )
      const saved = getDiscoveredModels(source, settings.commitMessageAi, hostKey, agent)
      const listedAt = source.discoveredAtByAgentByHost?.[hostKey]?.[agent] ?? 0
      // An unchanged list still renews its listing time, at most hourly, so it keeps bounding generation.
      if (
        JSON.stringify(saved) === JSON.stringify(savedDiscoveredModels(result.models)) &&
        Date.now() - listedAt < LISTING_RENEW_MS
      ) {
        return
      }
      return writeSourceControlAiSettings((current) =>
        withDiscoveredModels(current, agent, result.models, hostKey)
      )
    })
    .catch(() => undefined)
}

/** Ask the card's host CLI for its text models when a picker opens; the saved list feeds the menu. */
export function useTextActionModelDiscovery(
  hostKey: string,
  repoId: string | undefined,
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>,
  environmentId?: string
) {
  const [models, setModels] = useState<ReturnType<typeof withDiscoveredModels>>()
  const request = useRef<AbortController | null>(null)
  const [listing, setListing] = useState<TuiAgent | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      request.current?.abort()
    }
  }, [])
  const discover = useCallback(
    (agent: TuiAgent) => {
      if (getCommitMessageAgentCapability(agent)?.modelSource !== 'dynamic') {
        return
      }
      if (environmentId) {
        // Paired hosts can list models without a repository. Keep the answer in this host's editor.
        const target = { kind: 'environment' as const, environmentId }
        request.current?.abort()
        const controller = new AbortController()
        request.current = controller
        setListing(agent)
        void readModelMenuCatalog({ target, agent }, true, controller.signal)
          .then((answer) => {
            if (!answer || answer.origin === 'unknown' || !answer.models.length) {
              return
            }
            const listed = answer.models.map(
              ({ id, label, efforts, defaultEffort, isDefault }) => ({
                id,
                label,
                isDefault,
                defaultThinkingLevel: defaultEffort,
                thinkingLevels: efforts.map(({ value, label }) => ({ id: value, label }))
              })
            )
            setModels((previous) =>
              withDiscoveredModels(
                { ...getDefaultSourceControlAiSettings(), ...previous },
                agent,
                listed,
                hostKey
              )
            )
          })
          .catch(() => undefined)
          .finally(() => {
            if (!controller.signal.aborted) {
              setListing(null)
            }
          })
        return
      }
      if (!writeSourceControlAiSettings) {
        return
      }
      const key = `${hostKey} ${agent}`
      let run = pending.get(key)
      if (!run) {
        // A repository with no worktree has nothing to ask through, so it keeps its saved list.
        const context = discoveryContext(hostKey, repoId)
        if (!context) {
          return
        }
        run = listTextModels(agent, hostKey, context, writeSourceControlAiSettings).finally(() =>
          pending.delete(key)
        )
        pending.set(key, run)
      }
      setListing(agent)
      void run.then(() => {
        if (mounted.current) {
          setListing((current) => (current === agent ? null : current))
        }
      })
    },
    [hostKey, repoId, writeSourceControlAiSettings, environmentId]
  )
  return { listing, discover, models }
}
