import type React from 'react'
import { useId, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { OpenInApplication } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { OPEN_IN_APPLICATIONS_MAX } from '../../../../../shared/editor/launch/open-in-applications'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { Label } from '../../ui/label'
import { OpenInMenuRow } from './OpenInMenuRow'
import {
  isOpenInAppPresetAdded,
  OpenInApplicationIcon,
  getOpenInAppPresets,
  type OpenInAppPreset
} from '@/lib/files/os-open/open-in-app-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

type OpenInMenuSettingProps = {
  applications: OpenInApplication[] | undefined
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

type OpenInApplicationsDraftState = {
  sourceApplications: OpenInApplication[] | undefined
  draft: OpenInApplication[]
}

function createOpenInApplication(): OpenInApplication {
  return {
    id: createBrowserUuid(),
    label: '',
    command: ''
  }
}

function createPresetOpenInApplication(preset: OpenInAppPreset): OpenInApplication {
  return {
    id: preset.id,
    label: preset.label,
    command: preset.command
  }
}

function createOpenInApplicationsDraftState(
  openInApplications: OpenInApplication[] | undefined
): OpenInApplicationsDraftState {
  return {
    sourceApplications: openInApplications,
    draft: openInApplications ?? []
  }
}

function resolveOpenInApplicationsDraftState(
  state: OpenInApplicationsDraftState,
  openInApplications: OpenInApplication[] | undefined
): OpenInApplicationsDraftState {
  if (state.sourceApplications === openInApplications) {
    return state
  }
  // Why: saving another row reloads this list; a row not saved yet must survive that.
  const saved = openInApplications ?? []
  const previouslySaved = state.sourceApplications ?? []
  const draft = state.draft.flatMap((application) => {
    const savedApplication = findOpenInApplication(saved, application)
    if (savedApplication) {
      return [isCompleteOpenInApplication(application) ? savedApplication : application]
    }
    return isCompleteOpenInApplication(application) &&
      findOpenInApplication(previouslySaved, application)
      ? []
      : [application]
  })
  draft.push(...saved.filter((application) => !findOpenInApplication(draft, application)))
  return { sourceApplications: openInApplications, draft }
}

function isCompleteOpenInApplication(application: OpenInApplication): boolean {
  return application.label.trim() !== '' && application.command.trim() !== ''
}

function findOpenInApplication(
  applications: OpenInApplication[],
  target: OpenInApplication
): OpenInApplication | undefined {
  return applications.find((application) => application.id === target.id)
}

/** An incomplete row keeps its saved version, or stays out until it is filled in. */
function committableOpenInApplications(
  draft: OpenInApplication[],
  saved: OpenInApplication[]
): OpenInApplication[] {
  return draft.flatMap((application) => {
    const committable = isCompleteOpenInApplication(application)
      ? application
      : findOpenInApplication(saved, application)
    return committable ? [committable] : []
  })
}

export function useOpenInMenuDraft(applications: OpenInApplication[] | undefined) {
  const [draftState, setDraftState] = useState(() =>
    createOpenInApplicationsDraftState(applications)
  )
  const [editingIds, setEditingIds] = useState<ReadonlySet<string>>(new Set())

  const resolvedDraftState = resolveOpenInApplicationsDraftState(draftState, applications)
  if (resolvedDraftState !== draftState) {
    // Reconcile local menu drafts when settings reload from persistence.
    setDraftState(resolvedDraftState)
  }
  const draft = resolvedDraftState.draft
  return { draft, setDraftState, editingIds, setEditingIds }
}

export function OpenInMenuEditor({
  applications,
  updateSettings,
  draftOwner
}: OpenInMenuSettingProps & {
  draftOwner: ReturnType<typeof useOpenInMenuDraft>
}): React.JSX.Element {
  const t = useTranslate()
  const { draft, setDraftState, editingIds, setEditingIds } = draftOwner
  const fieldPrefix = useId()
  const newAppLabel = useRef<string | null>(null)
  const isAtLimit = draft.length >= OPEN_IN_APPLICATIONS_MAX

  const lastCommitted = useRef<{
    source: OpenInApplication[] | undefined
    apps: OpenInApplication[]
    json: string
  } | null>(null)

  const getCommittedBaseline = (): { apps: OpenInApplication[]; json: string } => {
    if (lastCommitted.current && lastCommitted.current.source === applications) {
      return lastCommitted.current
    }
    const saved = applications ?? []
    return { apps: saved, json: JSON.stringify(saved) }
  }

  const commit = async (nextDraft: OpenInApplication[]): Promise<void> => {
    const next = committableOpenInApplications(nextDraft, getCommittedBaseline().apps)
    lastCommitted.current = { source: applications, apps: next, json: JSON.stringify(next) }
    await updateSettings({ openInApplications: next })
  }
  const savePending = async (): Promise<void> => {
    const baseline = getCommittedBaseline()
    const next = committableOpenInApplications(draft, baseline.apps)
    if (JSON.stringify(next) !== baseline.json) {
      await commit(draft)
    }
  }
  useSaveBeforeWindowClose(draft, savePending)
  useSaveOnClose(() => void savePending())

  const updateDraft = (nextDraft: OpenInApplication[]): void => {
    setDraftState((current) => ({
      ...resolveOpenInApplicationsDraftState(current, applications),
      draft: nextDraft
    }))
  }

  const applyDraft = (nextDraft: OpenInApplication[]): void => {
    updateDraft(nextDraft)
    void commit(nextDraft)
  }

  const addPreset = (preset: OpenInAppPreset): void => {
    if (isAtLimit || isOpenInAppPresetAdded(draft, preset)) {
      return
    }
    const application = createPresetOpenInApplication(preset)
    // Why: an edited row can still hold the preset id, and rows are matched by id.
    const isIdTaken = findOpenInApplication(draft, application) !== undefined
    applyDraft([...draft, isIdTaken ? { ...application, id: createBrowserUuid() } : application])
  }

  const addCustomApp = (): void => {
    if (isAtLimit) {
      return
    }
    const application = createOpenInApplication()
    newAppLabel.current = `${fieldPrefix}-${application.id}-label`
    updateDraft([...draft, application])
    setEditingIds((current) => new Set([...current, application.id]))
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 grow basis-40 space-y-1">
          <Label>
            {t('auto.components.settings.OpenInMenuSetting.d686e15816', 'Open in apps')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.OpenInMenuSetting.9d0413817d',
              'Choose apps for the workspace’s Open in menu.'
            )}
          </p>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isAtLimit}
              className="shrink-0"
            >
              {t('auto.components.settings.OpenInMenuSetting.e4064916aa', 'Add app')}
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-64"
            onCloseAutoFocus={(event) => {
              const label = newAppLabel.current && document.getElementById(newAppLabel.current)
              newAppLabel.current = null
              if (label) {
                event.preventDefault()
                label.focus()
              }
            }}
          >
            {getOpenInAppPresets().map((preset) => {
              const isAdded = isOpenInAppPresetAdded(draft, preset)
              return (
                <DropdownMenuItem
                  key={preset.id}
                  disabled={isAdded || isAtLimit}
                  onSelect={() => addPreset(preset)}
                >
                  <OpenInApplicationIcon application={preset} size={14} />
                  <span className="min-w-0 truncate">{preset.label}</span>
                  {isAdded && (
                    <DropdownMenuShortcut>
                      <span className="inline-flex items-center gap-1">
                        <Check className="size-3" />
                        {t('auto.components.settings.OpenInMenuSetting.c1d817e027', 'Added')}
                      </span>
                    </DropdownMenuShortcut>
                  )}
                </DropdownMenuItem>
              )
            })}
            <DropdownMenuItem disabled={isAtLimit} onSelect={addCustomApp}>
              <OpenInApplicationIcon application={{ command: '' }} size={14} />
              <span className="min-w-0 truncate">
                {t('auto.components.settings.OpenInMenuSetting.03b00b1f64', 'Custom app')}
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {draft.length > 0 && (
        <div className="divide-y divide-border/40">
          {draft.map((application, index) => {
            const editing =
              editingIds.has(application.id) || !isCompleteOpenInApplication(application)
            return (
              <OpenInMenuRow
                key={application.id}
                fieldId={`${fieldPrefix}-${application.id}`}
                application={application}
                editing={editing}
                onEditToggle={() =>
                  setEditingIds((current) => {
                    const next = new Set(current)
                    if (next.has(application.id)) {
                      next.delete(application.id)
                    } else {
                      next.add(application.id)
                    }
                    return next
                  })
                }
                onRemove={() => {
                  const next = draft.filter((entry) => entry.id !== application.id)
                  applyDraft(next)
                  setEditingIds((current) => {
                    const nextEditing = new Set(current)
                    nextEditing.delete(application.id)
                    return nextEditing
                  })
                }}
                onChange={(updates) => {
                  const next = [...draft]
                  next[index] = { ...application, ...updates }
                  updateDraft(next)
                }}
                onCommit={() => {
                  if (
                    isCompleteOpenInApplication(application) ||
                    findOpenInApplication(applications ?? [], application)
                  ) {
                    void commit(draft)
                  }
                }}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
