import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import {
  isWorktreeLaunchProfiles,
  type WorktreeLaunchProfile
} from '#shared/agent-launch/catalog/worktree-launch-profiles'

function parseProfiles(text: string): WorktreeLaunchProfile[] | null {
  try {
    const value: unknown = JSON.parse(text)
    return isWorktreeLaunchProfiles(value) ? value : null
  } catch {
    return null
  }
}

export function WorktreeLaunchProfilesSetting({
  profiles,
  onSave
}: {
  profiles?: WorktreeLaunchProfile[]
  onSave: (profiles: WorktreeLaunchProfile[]) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const value = draft ?? JSON.stringify(profiles ?? [], null, 2)
  const parsed = draft === null ? null : parseProfiles(draft)
  const invalid = draft !== null && parsed === null
  const save = async (): Promise<void> => {
    if (parsed === null || saving) {
      return
    }
    setSaving(true)
    setSaveFailed(false)
    try {
      await onSave(parsed)
      setDraft(null)
    } catch {
      setSaveFailed(true)
    }
    setSaving(false)
  }
  return (
    <div className="space-y-2">
      <Textarea
        aria-label={t('settings.chat.launch.worktreeProfilesJson', 'Launch profiles in JSON')}
        aria-invalid={invalid || undefined}
        variant="code"
        className="max-w-2xl"
        spellCheck={false}
        value={value}
        disabled={saving}
        onChange={(event) => {
          setDraft(event.target.value)
          setSaveFailed(false)
        }}
      />
      {invalid || saveFailed ? (
        <p role="status" className="text-sm text-destructive">
          {invalid
            ? t(
                'settings.chat.launch.worktreeProfilesInvalid',
                'Enter a JSON list of profiles with a unique name, a known agent ID and a prompt.'
              )
            : t(
                'settings.chat.launch.worktreeProfilesSaveFailed',
                'Could not save worktree launch profiles.'
              )}
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!parsed || saving}
        onClick={() => void save()}
      >
        {t('settings.chat.launch.worktreeProfilesSave', 'Save profiles')}
      </Button>
    </div>
  )
}
