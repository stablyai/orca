import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useMemo, useRef } from 'react'
import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type {
  SourceControlAiSettingsPatch,
  SourceControlAiSettings
} from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { SOURCE_CONTROL_TEXT_ACTION_IDS } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'

import {
  CUSTOM_AGENT_ID,
  isCustomAgentId
} from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { CustomAgentCommandField } from './CustomAgentCommandField'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'

const RESOLVED_WRITE_QUEUE = Promise.resolve()
import { SOURCE_CONTROL_AI_SETTINGS_SECTION_ID } from './source-control-ai-settings-targets'
import { SourceControlAiActionRecipeDefaults } from './SourceControlAiActionRecipeDefaults'
import { matchesSettingsSearch, type SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { getSettingOwnershipSummary } from '../page/setting-ownership'
import { useTranslate } from '@/i18n/use-translate'
import { useServerSettingValue } from '../host-scope/use-host-setting'
import { normalizeDisabledTuiAgents } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { HostedReviewCreationDefaults } from './HostedReviewCreationDefaults'
import { aiReviewSettingsSection } from './AiReviewSettingsSection'
import {
  getHostedReviewCreationDefaultsSearchEntry,
  getShowSourceControlAiActionsSearchEntry
} from './commit-message-ai-search'

type CommitMessageAiPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  writeSourceControlAiSettings?: (patch: SourceControlAiSettingsPatch) => Promise<void>
  onCustomPromptDirtyChange?: (dirty: boolean) => void
  customPromptDiscardSignal?: number
  settingsSearchQuery?: string
  /** The host selected in Settings, whose models the action recipes choose from. */
  hostScope?: SettingsHostScope
}

function readSettings(settings: GlobalSettings): SourceControlAiSettings {
  return normalizeSourceControlAiSettings(settings.sourceControlAi, settings.commitMessageAi)
}

function readHostDisabledTuiAgents(reply: HostSettingsReply): TuiAgent[] | undefined {
  return reply.disabledTuiAgents && normalizeDisabledTuiAgents(reply.disabledTuiAgents)
}

export function CommitMessageAiPane({
  settings,
  updateSettings,
  writeSourceControlAiSettings,
  onCustomPromptDirtyChange,
  customPromptDiscardSignal,
  settingsSearchQuery,
  hostScope
}: CommitMessageAiPaneProps): React.JSX.Element {
  const t = useTranslate()
  const remoteEnvironmentId = hostScope
    ? (runtimeTargetEnvironmentId(hostScope.target) ?? undefined)
    : undefined
  const storeSearchQuery = useAppStoreKey('settingsSearchQuery')
  const searchQuery = settingsSearchQuery ?? storeSearchQuery
  const config = readSettings(settings)
  const hostDisabledTuiAgents = useServerSettingValue({
    environmentId: config.enabled && hostScope?.available ? (remoteEnvironmentId ?? null) : null,
    read: readHostDisabledTuiAgents,
    updateFailedMessage: ''
  }).setting
  const ownership = getSettingOwnershipSummary('sourceControlAiDefaults', t)
  const settingsWriteQueueRef = useRef<Promise<void>>(RESOLVED_WRITE_QUEUE)

  const localWriteConfig = (patch: SourceControlAiSettingsPatch): Promise<void> => {
    const next = settingsWriteQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        const latestSettings = useAppStore.getState().settings ?? settings
        const current = readSettings(latestSettings)
        const resolvedPatch = typeof patch === 'function' ? patch(current) : patch
        await updateSettings({
          sourceControlAi: {
            ...current,
            ...resolvedPatch
          }
        })
      })
    settingsWriteQueueRef.current = next
    return next
  }
  const writeConfig = writeSourceControlAiSettings ?? localWriteConfig

  const writeImmediateConfig = (patch: SourceControlAiSettingsPatch): void => {
    void writeConfig(patch).catch((error: unknown) => {
      console.error('Failed to update settings:', error)
    })
  }

  const onToggleEnabled = (): void => {
    writeImmediateConfig({ enabled: !config.enabled })
  }

  const onCustomCommandChange = (value: string): void => {
    writeImmediateConfig({ customAgentCommand: value })
  }

  const onPrDefaultChange = (
    key: keyof NonNullable<SourceControlAiSettings['prCreationDefaults']>,
    value: boolean
  ): void => {
    writeImmediateConfig((current) => ({
      prCreationDefaults: {
        ...current.prCreationDefaults,
        [key]: value
      }
    }))
  }

  const sections: React.ReactNode[] = []
  const customCommandInUse =
    isCustomAgentId(config.agentId) ||
    config.customAgentCommand.trim().length > 0 ||
    SOURCE_CONTROL_TEXT_ACTION_IDS.some(
      (actionId) => config.actions?.[actionId]?.agentId === CUSTOM_AGENT_ID
    )

  const showSourceControlAiActionsSearchEntry = getShowSourceControlAiActionsSearchEntry()
  const customCommandSearchEntry = useMemo((): SettingsSearchEntry => {
    return {
      title: t('auto.components.settings.CommitMessageAiPane.47e45cbd5a', 'Custom command'),
      description: t(
        'auto.components.settings.CommitMessageAiPane.1ef29f8c29',
        'Command line Orca runs when a text recipe uses Custom command.'
      ),
      keywords: searchKeywords(
        [
          ['auto.components.settings.CommitMessageAiPane.25350d670f', 'custom'],
          ['auto.components.settings.CommitMessageAiPane.54038660e0', 'command'],
          ['auto.components.settings.CommitMessageAiPane.407d28bde6', 'cli'],
          ['auto.components.settings.CommitMessageAiPane.1df7d71313', 'binary'],
          ['auto.components.settings.CommitMessageAiPane.a69e1fe91a', 'prompt'],
          ['auto.components.settings.CommitMessageAiPane.fc1a525fa5', 'placeholder']
        ],
        t
      )
    }
  }, [t])

  if (matchesSettingsSearch(searchQuery, showSourceControlAiActionsSearchEntry)) {
    sections.push(
      <SearchableSetting
        key="enabled"
        title={t(
          'auto.components.settings.CommitMessageAiPane.d5b45a3628',
          'Show Source Control AI actions'
        )}
        description={t(
          'auto.components.settings.CommitMessageAiPane.7bcad2b200',
          'Adds action recipes for Source Control commit, pull request, branch-name, and fix actions.'
        )}
        keywords={showSourceControlAiActionsSearchEntry.keywords}
        className="flex items-center justify-between gap-4 py-3"
      >
        <div className="space-y-1">
          <Label>
            {t(
              'auto.components.settings.CommitMessageAiPane.d5b45a3628',
              'Show Source Control AI actions'
            )}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.CommitMessageAiPane.2339a89104',
              'Show buttons that run the selected agent with each action’s template.'
            )}
          </p>
        </div>
        <Switch
          aria-label={t(
            'auto.components.settings.CommitMessageAiPane.d5b45a3628',
            'Show Source Control AI actions'
          )}
          checked={config.enabled}
          onCheckedChange={onToggleEnabled}
        />
      </SearchableSetting>
    )
  }

  sections.push(
    <SourceControlAiActionRecipeDefaults
      key="action-recipes"
      config={config}
      customPromptDiscardSignal={customPromptDiscardSignal}
      onCustomPromptDirtyChange={onCustomPromptDirtyChange}
      searchQuery={searchQuery}
      writeConfig={writeConfig}
      remoteEnvironmentId={remoteEnvironmentId}
      hostDisabledTuiAgents={
        hostDisabledTuiAgents.state === 'ready' ? hostDisabledTuiAgents.value : undefined
      }
    />
  )

  if (
    config.enabled &&
    (customCommandInUse || matchesSettingsSearch(searchQuery, customCommandSearchEntry))
  ) {
    sections.push(
      <SearchableSetting
        key="custom-command"
        title={t('auto.components.settings.CommitMessageAiPane.47e45cbd5a', 'Custom command')}
        description={t(
          'auto.components.settings.CommitMessageAiPane.1ef29f8c29',
          'Command line Orca runs when a text recipe uses Custom command.'
        )}
        keywords={customCommandSearchEntry.keywords}
        className="space-y-2 py-3"
      >
        <CustomAgentCommandField
          id="source-control-ai-custom-command"
          value={config.customAgentCommand}
          onChange={onCustomCommandChange}
        />
      </SearchableSetting>
    )
  }

  if (
    config.enabled &&
    matchesSettingsSearch(searchQuery, getHostedReviewCreationDefaultsSearchEntry())
  ) {
    const prDefaults = config.prCreationDefaults ?? {}
    sections.push(
      <HostedReviewCreationDefaults
        key="pr-creation-defaults"
        prDefaults={prDefaults}
        onPrDefaultChange={onPrDefaultChange}
      />
    )
  }

  sections.push(aiReviewSettingsSection(searchQuery, { settings }))

  return (
    <div
      id={SOURCE_CONTROL_AI_SETTINGS_SECTION_ID}
      data-settings-section={SOURCE_CONTROL_AI_SETTINGS_SECTION_ID}
    >
      <SettingsGroup
        title={t(
          'auto.components.settings.CommitMessageAiPane.ad66ff886d',
          'Source Control AI defaults'
        )}
        description={ownership.description}
      >
        {sections}
      </SettingsGroup>
    </div>
  )
}
