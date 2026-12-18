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
import type { AgentStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { useAgentLaunchFieldWrite } from './use-agent-launch-field-write'

export type DshProfilePatchEditorProps = {
  argsText: string
  shell?: AgentStartupShell
  disabled?: boolean
  onApplyArgs: (transform: (latestArgs: string) => string) => void | Promise<void>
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
  if (problem === 'unclosedQuote') {
    return t(
      'settings.agents.dshUnclosedQuote',
      'Close the quote in Arguments before editing profile or patch overlays.'
    )
  }
  return t('settings.agents.dshMissingPatchValue', 'Arguments contain --patch without a file path.')
}

export function DshProfilePatchEditor({
  argsText,
  shell = 'posix',
  disabled = false,
  onApplyArgs
}: DshProfilePatchEditorProps): React.JSX.Element {
  const t = useTranslate()
  const parsed = readDshProfileAndPatches(argsText, shell)
  const unparseable = parsed.problem === 'unclosedQuote'
  const controlsDisabled = disabled || unparseable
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
    if (controlsDisabled || pending || profileDraft === null) {
      return
    }
    const trimmed = profileDraft.trim()
    if (validateDshProfileName(trimmed) !== null) {
      return
    }
    if (trimmed === parsed.profile && !parsed.problem) {
      setProfileDraft(null)
      return
    }
    write(
      `profile:${trimmed}`,
      () => onApplyArgs((latest) => setDshProfileArg(latest, trimmed, shell)),
      () => setProfileDraft(null)
    )
  }

  const resetProfile = (): void => {
    if (controlsDisabled || pending) {
      return
    }
    discardedProfileRef.current = false
    write(
      'profile:',
      () => onApplyArgs((latest) => setDshProfileArg(latest, '', shell)),
      () => setProfileDraft(null)
    )
  }

  const addPatch = (): void => {
    if (controlsDisabled || pending) {
      return
    }
    const trimmed = patchDraft.trim()
    if (!trimmed) {
      return
    }
    write(
      `patch:add:${trimmed}`,
      () => onApplyArgs((latest) => addDshPatchArg(latest, trimmed, shell)),
      () => setPatchDraft('')
    )
  }

  const removePatch = (patch: string, occurrence: number): void => {
    if (controlsDisabled || pending) {
      return
    }
    write(`patch:rm:${occurrence}:${patch}`, () =>
      onApplyArgs((latest) => removeDshPatchArg(latest, patch, occurrence, shell))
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
            disabled={controlsDisabled}
            readOnly={pending}
            onChange={(event) => {
              discardedProfileRef.current = false
              setProfileDraft(event.target.value)
            }}
            onBlur={commitProfile}
            onKeyDown={(event) => {
              if (controlsDisabled || pending) {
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
          {(parsed.profile || profileDraft) && !controlsDisabled && (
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
                  disabled={controlsDisabled || pending}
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
            disabled={controlsDisabled}
            readOnly={pending}
            onChange={(event) => setPatchDraft(event.target.value)}
            onKeyDown={(event) => {
              if (controlsDisabled || pending) {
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
            disabled={controlsDisabled || pending || !patchDraft.trim()}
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
