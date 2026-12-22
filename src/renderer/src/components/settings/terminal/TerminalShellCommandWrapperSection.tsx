import { useRef, useState } from 'react'
import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { normalizeShellCommandWrapper } from '../../../../../shared/shell-command-wrapper'
import { Input } from '../../ui/input'
import { SettingsRow, SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getTerminalShellCommandWrapperSearchEntries } from './appearance/terminal-window-search'
import { useTranslate } from '@/i18n/use-translate'

type TerminalShellCommandWrapperSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

type DraftState = {
  sourceValue: string
  draft: string
}

function createDraftState(sourceValue: string | undefined): DraftState {
  const normalized = sourceValue ?? ''
  return { sourceValue: normalized, draft: normalized }
}

function resolveDraftState(state: DraftState, sourceValue: string | undefined): DraftState {
  const nextSource = sourceValue ?? ''
  if (state.sourceValue === nextSource) {
    return state
  }
  // Why: external settings updates win only when the field is not mid-edit.
  if (state.draft === state.sourceValue) {
    return createDraftState(nextSource)
  }
  return { ...state, sourceValue: nextSource }
}

export function TerminalShellCommandWrapperSection({
  settings,
  updateSettings
}: TerminalShellCommandWrapperSectionProps): React.JSX.Element {
  const t = useTranslate()
  const [draftState, setDraftState] = useState(() => createDraftState(settings.shellCommandWrapper))
  const skipNextBlurCommit = useRef(false)
  const resolved = resolveDraftState(draftState, settings.shellCommandWrapper)
  if (resolved !== draftState) {
    setDraftState(resolved)
  }

  const commit = (): void => {
    const normalized = normalizeShellCommandWrapper(resolved.draft) ?? ''
    // Keep the draft dirty until settings reflects the persisted value; updateSettings may resolve asynchronously.
    setDraftState({ ...resolved, draft: normalized })
    if (normalized !== (settings.shellCommandWrapper ?? '')) {
      updateSettings({ shellCommandWrapper: normalized })
    }
  }

  const sectionTitle = t(
    'auto.components.settings.TerminalShellCommandWrapperSection.title',
    'Shell Command Wrapper'
  )
  const sectionDescription = t(
    'auto.components.settings.TerminalShellCommandWrapperSection.description',
    'Optional template that wraps agent and terminal launch commands so they run inside a project environment (for example devenv or nix-shell).'
  )
  const [searchEntry] = getTerminalShellCommandWrapperSearchEntries()
  const placeholder = t(
    'auto.components.settings.TerminalShellCommandWrapperSection.placeholder',
    'devenv shell -- $CMD'
  )

  return (
    <section key="shell-command-wrapper" className="space-y-3">
      <SettingsSubsectionHeader title={sectionTitle} description={sectionDescription} />

      <div className="divide-y divide-border/40">
        <SearchableSetting
          title={searchEntry.title}
          description={searchEntry.description}
          keywords={searchEntry.keywords}
        >
          <SettingsRow
            alignTop
            label={searchEntry.title}
            description={searchEntry.description}
            control={
              <Input
                value={resolved.draft}
                onChange={(e) =>
                  setDraftState((current) => ({
                    ...resolveDraftState(current, settings.shellCommandWrapper),
                    draft: e.target.value
                  }))
                }
                onBlur={() => {
                  if (skipNextBlurCommit.current) {
                    skipNextBlurCommit.current = false
                    return
                  }
                  commit()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commit()
                    e.currentTarget.blur()
                  }
                  if (e.key === 'Escape') {
                    skipNextBlurCommit.current = true
                    setDraftState(createDraftState(settings.shellCommandWrapper))
                    e.currentTarget.blur()
                  }
                }}
                placeholder={placeholder}
                spellCheck={false}
                variant="code"
                className="h-8 w-[min(28rem,100%)]"
                aria-label={searchEntry.title}
              />
            }
          />
        </SearchableSetting>
      </div>
    </section>
  )
}
