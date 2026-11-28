import type React from 'react'
import { useState } from 'react'
import { Check, ChevronDown, Pencil, Trash2 } from 'lucide-react'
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
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { cn } from '@/lib/class-names'
import {
  getOpenInAppPreset,
  isOpenInAppPresetAdded,
  OpenInApplicationIcon,
  getOpenInAppPresets,
  type OpenInAppPreset
} from '@/lib/files/os-open/open-in-app-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

type OpenInMenuSettingProps = {
  applications: OpenInApplication[] | undefined
  updateSettings: (updates: Partial<GlobalSettings>) => void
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

export function createPresetOpenInApplication(preset: OpenInAppPreset): OpenInApplication {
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

function OpenInMenuRow({
  application,
  editing,
  onEditToggle,
  onRemove,
  onChange,
  onCommit
}: {
  application: OpenInApplication
  editing: boolean
  onEditToggle: () => void
  onRemove: () => void
  onChange: (updates: Pick<OpenInApplication, 'label' | 'command'>) => void
  onCommit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const preset = getOpenInAppPreset(application)
  const isPreset =
    preset !== null &&
    (application.id === preset.id ||
      application.label.trim().toLowerCase() === preset.label.toLowerCase())

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/50">
          <OpenInApplicationIcon application={application} size={16} />
        </div>

        <div className="min-w-0 flex-1 sm:min-w-[12rem]">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium leading-none">
              {application.label.trim() ||
                t('auto.components.settings.OpenInMenuSetting.f79084947b', 'New app')}
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
            {application.command.trim() ||
              t('auto.components.settings.OpenInMenuSetting.3743ed080c', 'Set command')}
          </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onEditToggle}
            title={
              editing
                ? t('auto.components.settings.OpenInMenuSetting.494ed535cd', 'Collapse app details')
                : t('auto.components.settings.OpenInMenuSetting.af7d1c3656', 'Edit app')
            }
            aria-label={
              editing
                ? t('auto.components.settings.OpenInMenuSetting.494ed535cd', 'Collapse app details')
                : t('auto.components.settings.OpenInMenuSetting.af7d1c3656', 'Edit app')
            }
            aria-expanded={editing}
            className={cn(
              'size-7 text-muted-foreground hover:text-foreground',
              editing && 'text-foreground'
            )}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onRemove}
            title={t('auto.components.settings.OpenInMenuSetting.a261931d29', 'Remove app')}
            aria-label={t('auto.components.settings.OpenInMenuSetting.a261931d29', 'Remove app')}
            className="size-7 text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {editing && (
        <div
          className={cn(
            'mt-3 grid grid-cols-1 gap-2 pl-10',
            !isPreset && 'sm:grid-cols-[minmax(12rem,1fr)_minmax(12rem,1fr)]'
          )}
        >
          {!isPreset && (
            <div className="space-y-1">
              <Label className="text-[11px] text-muted-foreground">
                {t('auto.components.settings.OpenInMenuSetting.e1fc0085c6', 'Menu label')}
              </Label>
              <Input
                value={application.label}
                placeholder={t('auto.components.settings.OpenInMenuSetting.3ebe650f74', 'App name')}
                onChange={(event) =>
                  onChange({ label: event.target.value, command: application.command })
                }
                onBlur={onCommit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    onCommit()
                    event.currentTarget.blur()
                  }
                }}
              />
            </div>
          )}
          <div className="space-y-1">
            <Label className="text-[11px] text-muted-foreground">
              {t('auto.components.settings.OpenInMenuSetting.ba1422ee07', 'Terminal command')}
            </Label>
            <Input
              value={application.command}
              placeholder={t('auto.components.settings.OpenInMenuSetting.810ef39b56', 'cursor')}
              spellCheck={false}
              className="font-mono text-xs"
              onChange={(event) =>
                onChange({ label: application.label, command: event.target.value })
              }
              onBlur={onCommit}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  onCommit()
                  event.currentTarget.blur()
                }
              }}
            />
            <p className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.settings.OpenInMenuSetting.eb55b87570',
                'The command you would type in Terminal to open this app.'
              )}
            </p>
          </div>
        </div>
      )}
    </div>
  )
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

export function OpenInMenuSetting(props: OpenInMenuSettingProps): React.JSX.Element {
  const draftOwner = useOpenInMenuDraft(props.applications)
  return <OpenInMenuEditor {...props} draftOwner={draftOwner} />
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
  const isAtLimit = draft.length >= OPEN_IN_APPLICATIONS_MAX

  const commit = (nextDraft: OpenInApplication[]): void => {
    updateSettings({
      openInApplications: committableOpenInApplications(nextDraft, applications ?? [])
    })
  }

  const updateDraft = (nextDraft: OpenInApplication[]): void => {
    setDraftState((current) => ({
      ...resolveOpenInApplicationsDraftState(current, applications),
      draft: nextDraft
    }))
  }

  const applyDraft = (nextDraft: OpenInApplication[]): void => {
    updateDraft(nextDraft)
    commit(nextDraft)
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
    updateDraft([...draft, application])
    setEditingIds((current) => new Set([...current, application.id]))
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <Label>
            {t('auto.components.settings.OpenInMenuSetting.d686e15816', 'Open in apps')}
          </Label>
          <p className="text-xs text-muted-foreground">
            {t(
              'auto.components.settings.OpenInMenuSetting.9d0413817d',
              "Choose apps available from a workspace's Open in menu."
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
              className="h-8 shrink-0 gap-1.5"
            >
              <span className="group-data-[compact]/settings-shell:min-w-0 group-data-[compact]/settings-shell:truncate">
                {t('auto.components.settings.OpenInMenuSetting.e4064916aa', 'Add app')}
              </span>
              <ChevronDown className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            {getOpenInAppPresets().map((preset) => {
              const isAdded = isOpenInAppPresetAdded(draft, preset)
              return (
                <DropdownMenuItem
                  key={preset.id}
                  disabled={isAdded || isAtLimit}
                  onSelect={() => addPreset(preset)}
                  className="gap-2"
                >
                  <OpenInApplicationIcon application={preset} size={14} />
                  <span className="min-w-0 truncate">{preset.label}</span>
                  {isAdded && (
                    <DropdownMenuShortcut className="inline-flex items-center gap-1">
                      <Check className="size-3" />
                      {t('auto.components.settings.OpenInMenuSetting.c1d817e027', 'Added')}
                    </DropdownMenuShortcut>
                  )}
                </DropdownMenuItem>
              )
            })}
            <DropdownMenuItem disabled={isAtLimit} onSelect={addCustomApp} className="gap-2">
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
                onCommit={() => commit(draft)}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
