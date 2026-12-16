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

function currentPlatform(): NodeJS.Platform | undefined {
  return typeof window !== 'undefined' ? window.api?.platform?.get().platform : undefined
}

/** Serializes DSH argument saves so an overlay click after a raw Arguments edit merges only onto succeeded writes. */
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
  const tailRef = useRef<Promise<void>>(Promise.resolve())
  const inFlightRef = useRef(0)
  const committedValueRef = useRef<string | null>(null)

  const enqueueDsh = (
    fallbackArgs: string | null,
    compute: (latest: string) => string,
    persist: (value: string) => void | Promise<void>
  ): Promise<void> => {
    inFlightRef.current += 1
    const run = async (): Promise<void> => {
      const base = committedValueRef.current ?? fallbackArgs ?? ''
      const nextValue = compute(base)
      try {
        await persist(nextValue)
        committedValueRef.current = nextValue
      } finally {
        inFlightRef.current -= 1
        if (inFlightRef.current === 0) {
          committedValueRef.current = null
        }
      }
    }
    const queued = tailRef.current.catch(() => undefined).then(run)
    tailRef.current = queued.catch(() => undefined)
    return queued
  }

  const trackSave = async (
    agent: string,
    value: string,
    persist: (value: string) => void | Promise<void>
  ): Promise<void> => {
    if (agent === 'dsh') {
      await enqueueDsh(null, () => value, persist)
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
        onApplyArgs={(transform) => enqueueDsh(renderedArgs, transform, persist)}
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
    const platform = currentPlatform()
    write(
      `profile:${normalized}`,
      () => onApplyArgs((latest) => setDshProfileArg(latest, normalized, platform)),
      () => setProfileDraft(null)
    )
  }

  const resetProfile = (): void => {
    if (disabled || pending) {
      return
    }
    discardedProfileRef.current = false
    const platform = currentPlatform()
    write(
      'profile:',
      () => onApplyArgs((latest) => setDshProfileArg(latest, '', platform)),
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
    const platform = currentPlatform()
    write(
      `patch:add:${trimmed}`,
      () => onApplyArgs((latest) => addDshPatchArg(latest, trimmed, platform)),
      () => setPatchDraft('')
    )
  }

  const removePatch = (patch: string, occurrence: number): void => {
    if (disabled || pending) {
      return
    }
    const platform = currentPlatform()
    write(`patch:rm:${occurrence}:${patch}`, () =>
      onApplyArgs((latest) => removeDshPatchArg(latest, patch, occurrence, platform))
    )
  }

  const patchSeen = new Map<string, number>()
  const patchEntries = parsed.patches.map((patch) => {
    const occurrence = (patchSeen.get(patch) ?? 0) + 1
    patchSeen.set(patch, occurrence)
    return { id: occurrence === 1 ? patch : `${patch}\0${occurrence}`, patch, occurrence }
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
                  onClick={() => removePatch(entry.patch, entry.occurrence)}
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
