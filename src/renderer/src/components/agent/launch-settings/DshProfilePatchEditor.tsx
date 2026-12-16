import { useId, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import {
  DSH_DEFAULT_ACP_PROFILE,
  addDshPatchArg,
  readDshProfileAndPatches,
  removeDshPatchArg,
  setDshProfileArg,
  validateDshProfileName,
  type DshProfileAndPatchesProblem
} from '../../../../../shared/agent-launch/choices/dsh-profile-patch-args'
import type { AgentChoicePatch } from '../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { AgentLaunchSettingsMutation } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { useAgentLaunchFieldWrite } from './use-agent-launch-field-write'

export type DshProfilePatchEditorProps = {
  argsText: string
  disabled?: boolean
  onApplyArgs: (transform: (latestArgs: string) => string) => void | Promise<void>
}

/** Tracks in-flight DSH argument saves so an overlay click right after a raw Arguments edit merges onto the queued value. */
export function useLatestDshArgsWriter(): {
  choiceSave: (
    agent: TuiAgent,
    mutate: (mutation: AgentLaunchSettingsMutation) => Promise<void>
  ) => (patch: AgentChoicePatch | undefined, userArgs: string) => Promise<void>
  bindRow: (
    agent: string,
    visible: boolean,
    renderedArgs: string,
    persist: (value: string) => void | Promise<void>
  ) => {
    onSaveArgs: (value: string) => Promise<void>
    launchOverlayEditor: React.ReactNode
  }
} {
  const pendingRef = useRef<{ value: string; inFlight: number } | null>(null)
  const trackDshSave = async (
    value: string,
    persist: (value: string) => void | Promise<void>
  ): Promise<void> => {
    const previous = pendingRef.current
    pendingRef.current = { value, inFlight: (previous?.inFlight ?? 0) + 1 }
    try {
      await persist(value)
    } finally {
      const current = pendingRef.current
      if (current) {
        if (current.inFlight <= 1) {
          pendingRef.current = null
        } else {
          current.inFlight -= 1
        }
      }
    }
  }
  const trackSave = async (
    agent: string,
    value: string,
    persist: (value: string) => void | Promise<void>
  ): Promise<void> => {
    if (agent === 'dsh') {
      await trackDshSave(value, persist)
      return
    }
    await persist(value)
  }
  const choiceSave =
    (agent: TuiAgent, mutate: (mutation: AgentLaunchSettingsMutation) => Promise<void>) =>
    (patch: AgentChoicePatch | undefined, userArgs: string): Promise<void> =>
      trackSave(agent, userArgs, (value) =>
        mutate({ type: 'launch-choices', agent, patch, userArgs: value })
      )
  const renderEditor = (
    agent: string,
    visible: boolean,
    renderedArgs: string,
    persist: (value: string) => void | Promise<void>
  ): React.ReactNode =>
    agent === 'dsh' && visible ? (
      <DshProfilePatchEditor
        argsText={renderedArgs}
        onApplyArgs={(transform) => {
          const base = pendingRef.current ? pendingRef.current.value : renderedArgs
          return trackDshSave(transform(base), persist)
        }}
      />
    ) : undefined
  const bindRow = (
    agent: string,
    visible: boolean,
    renderedArgs: string,
    persist: (value: string) => void | Promise<void>
  ): {
    onSaveArgs: (value: string) => Promise<void>
    launchOverlayEditor: React.ReactNode
  } => ({
    onSaveArgs: (value: string) => trackSave(agent, value, persist),
    launchOverlayEditor: renderEditor(agent, visible, renderedArgs, persist)
  })
  return { choiceSave, bindRow }
}

function problemMessage(
  problem: DshProfileAndPatchesProblem | 'desktop' | 'invalid' | null,
  t: ReturnType<typeof useTranslate>
): string | null {
  if (!problem) {
    return null
  }
  if (problem === 'desktop' || problem === 'desktopProfile') {
    return t(
      'settings.agents.dshDesktopProfileReserved',
      'Profile "desktop" is reserved by DeepSeek Harness Desktop. Use "acp", "web", or a custom profile.'
    )
  }
  if (problem === 'invalid' || problem === 'invalidProfile') {
    return t(
      'settings.agents.dshInvalidProfileName',
      'Profile name cannot contain path separators or "." / "..".'
    )
  }
  if (problem === 'multipleProfiles') {
    return t(
      'settings.agents.dshMultipleProfiles',
      'Arguments specify --profile more than once. Saving a profile below keeps one.'
    )
  }
  if (problem === 'missingProfileValue') {
    return t(
      'settings.agents.dshMissingProfileValue',
      'Arguments contain --profile without a profile name.'
    )
  }
  return t('settings.agents.dshMissingPatchValue', 'Arguments contain --patch without a file path.')
}

export function DshProfilePatchEditor({
  argsText,
  disabled = false,
  onApplyArgs
}: DshProfilePatchEditorProps): React.JSX.Element {
  const t = useTranslate()
  const parsed = readDshProfileAndPatches(argsText)
  const [profileDraft, setProfileDraft] = useState<string | null>(null)
  const [patchDraft, setPatchDraft] = useState('')
  const discardedProfileRef = useRef(false)
  const { pending, write } = useAgentLaunchFieldWrite()
  const profileErrorId = useId()

  const displayedProfile = profileDraft ?? parsed.profile
  const draftValidation = profileDraft !== null ? validateDshProfileName(profileDraft) : null
  const activeError = problemMessage(draftValidation ?? parsed.problem ?? null, t)

  const commitProfile = (): void => {
    if (discardedProfileRef.current) {
      discardedProfileRef.current = false
      return
    }
    if (disabled || pending || profileDraft === null) {
      return
    }
    const trimmed = profileDraft.trim()
    if (validateDshProfileName(trimmed) !== null) {
      return
    }
    const normalized = trimmed === DSH_DEFAULT_ACP_PROFILE ? '' : trimmed
    if (normalized === parsed.profile && !parsed.problem) {
      setProfileDraft(null)
      return
    }
    write(
      `profile:${normalized}`,
      () => onApplyArgs((latest) => setDshProfileArg(latest, normalized)),
      () => setProfileDraft(null)
    )
  }

  const resetProfile = (): void => {
    if (disabled || pending) {
      return
    }
    discardedProfileRef.current = false
    write(
      'profile:',
      () => onApplyArgs((latest) => setDshProfileArg(latest, '')),
      () => setProfileDraft(null)
    )
  }

  const addPatch = (): void => {
    if (disabled || pending) {
      return
    }
    const trimmed = patchDraft.trim()
    if (!trimmed) {
      return
    }
    write(
      `patch:add:${trimmed}`,
      () => onApplyArgs((latest) => addDshPatchArg(latest, trimmed)),
      () => setPatchDraft('')
    )
  }

  const removePatch = (indexToRemove: number): void => {
    if (disabled || pending) {
      return
    }
    write(`patch:rm:${indexToRemove}:${parsed.patches[indexToRemove] ?? ''}`, () =>
      onApplyArgs((latest) => removeDshPatchArg(latest, indexToRemove))
    )
  }

  const patchSeen = new Map<string, number>()
  const patchEntries = parsed.patches.map((patch, position) => {
    const seen = (patchSeen.get(patch) ?? 0) + 1
    patchSeen.set(patch, seen)
    return { id: seen === 1 ? patch : `${patch}\0${seen}`, patch, position }
  })

  const profileLabel = t('settings.agents.dshProfileLabel', 'DSH profile')
  const patchesLabel = t('settings.agents.dshPatchOverlaysLabel', 'Patch overlays')
  const patchPlaceholder = t('settings.agents.dshPatchPlaceholder', '~/.dsh/providers.yml')

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{profileLabel}</span>
        <div className="flex items-center gap-2">
          <Input
            aria-label={profileLabel}
            aria-invalid={Boolean(activeError)}
            aria-describedby={activeError ? profileErrorId : undefined}
            value={displayedProfile}
            disabled={disabled}
            readOnly={pending}
            onChange={(event) => {
              discardedProfileRef.current = false
              setProfileDraft(event.target.value)
            }}
            onBlur={commitProfile}
            onKeyDown={(event) => {
              if (disabled || pending) {
                return
              }
              if (event.key === 'Enter') {
                discardedProfileRef.current = false
                commitProfile()
                event.currentTarget.blur()
              }
              if (event.key === 'Escape') {
                discardedProfileRef.current = true
                setProfileDraft(null)
                event.currentTarget.blur()
              }
            }}
            placeholder={DSH_DEFAULT_ACP_PROFILE}
            spellCheck={false}
            variant="code"
            className="h-7 flex-1"
          />
          {(parsed.profile || profileDraft) && !disabled && (
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={pending}
              onClick={resetProfile}
              className="h-7 shrink-0"
            >
              {t('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
            </Button>
          )}
        </div>
        {activeError ? (
          <p id={profileErrorId} className="text-2xs text-destructive">
            {activeError}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs text-muted-foreground">{patchesLabel}</span>
        {patchEntries.length > 0 ? (
          <ul className="space-y-1">
            {patchEntries.map((entry) => (
              <li
                key={entry.id}
                className="flex items-center gap-2 rounded-md border border-border/60 bg-background/50 px-2 py-1"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                  {entry.patch}
                </span>
                <Button
                  type="button"
                  variant="ghost-muted-destructive"
                  size="icon-xs"
                  disabled={disabled || pending}
                  aria-label={t('settings.agents.dshRemovePatch', 'Remove patch overlay {{path}}', {
                    path: entry.patch
                  })}
                  onClick={() => removePatch(entry.position)}
                  className="shrink-0"
                >
                  <X className="size-3" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex items-center gap-2">
          <Input
            aria-label={t('settings.agents.dshAddPatchInput', 'Add patch overlay file path')}
            value={patchDraft}
            disabled={disabled}
            readOnly={pending}
            onChange={(event) => setPatchDraft(event.target.value)}
            onKeyDown={(event) => {
              if (disabled || pending) {
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                addPatch()
              }
              if (event.key === 'Escape') {
                setPatchDraft('')
                event.currentTarget.blur()
              }
            }}
            placeholder={patchPlaceholder}
            spellCheck={false}
            variant="code"
            className="h-7 flex-1"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled || pending || !patchDraft.trim()}
            onClick={addPatch}
            className="h-7 shrink-0"
          >
            <Plus className="size-3" />
            {t('settings.agents.dshAddPatchButton', 'Add')}
          </Button>
        </div>
        <p className="text-2xs text-muted-foreground">
          {t(
            'settings.agents.dshProfilePatchHint',
            'Choose a DeepSeek Harness profile (default: acp) and Cordis --patch YAML/JSON files for third-party providers or plugins.'
          )}
        </p>
      </div>
    </div>
  )
}
