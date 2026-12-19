import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import {
  terminalProfileArgs,
  type TerminalProfile
} from '../../../../../../shared/agent-launch/choices/terminal-profile'

const emptyProfiles: TerminalProfile[] = []

export function TerminalProfiles({
  profiles = emptyProfiles,
  updateSettings
}: {
  profiles?: TerminalProfile[]
  updateSettings: (updates: { terminalProfiles: TerminalProfile[] }) => void | Promise<void>
}) {
  const t = useTranslate()
  const [draft, setDraft] = useState<TerminalProfile>()
  const duplicate = draft && profiles.some((p) => p.name === draft.name && p.agent === draft.agent)
  return (
    <section className="space-y-2 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t('agents.profiles.title', 'Terminal profiles')}</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={!!draft}
          onClick={() => setDraft({ agent: 'codex', name: '', config: '' })}
        >
          {t('agents.profiles.add', 'Add profile')}
        </Button>
      </div>
      {profiles.map((p) => (
        <div key={`${p.agent}@${p.name}`} className="flex items-center gap-3 text-sm">
          <code>
            {p.agent}@{p.name}
          </code>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{p.config}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void updateSettings({ terminalProfiles: profiles.filter((row) => row !== p) })
            }
          >
            {t('agents.profiles.remove', 'Remove')}
          </Button>
        </div>
      ))}
      {draft && (
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-xs text-muted-foreground">
            {t(
              'agents.profiles.help',
              'Use a local CLI configuration for a new tab or worker. Keep API keys in the CLI configuration. Profile names can contain letters, numbers, dots, underscores and hyphens.'
            )}
          </p>
          <div className="flex gap-2">
            <Select
              value={draft.agent}
              onValueChange={(agent) =>
                setDraft({ ...draft, agent: agent === 'claude' ? 'claude' : 'codex', config: '' })
              }
            >
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="codex">Codex</SelectItem>
                <SelectItem value="claude">Claude</SelectItem>
              </SelectContent>
            </Select>
            <Input
              aria-label={t('agents.profiles.name', 'Profile name')}
              placeholder={t('agents.profiles.name', 'Profile name')}
              value={draft.name}
              maxLength={64}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>
          <label className="block text-xs">
            {draft.agent === 'codex'
              ? t('agents.profiles.codex', 'Codex profile name (--profile)')
              : t('agents.profiles.claude', 'Absolute path to a trusted Claude settings JSON file')}
            <Input
              value={draft.config}
              onChange={(e) => setDraft({ ...draft, config: e.target.value.replaceAll('\\', '/') })}
            />
          </label>
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-muted-foreground">
              {duplicate
                ? t('agents.profiles.exists', 'This profile already exists.')
                : draft.name && `--agent ${draft.agent}@${draft.name}`}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setDraft(undefined)}>
              {t('agents.profiles.cancel', 'Cancel')}
            </Button>
            <Button
              size="sm"
              disabled={duplicate || !terminalProfileArgs(draft)}
              onClick={async () => {
                await updateSettings({ terminalProfiles: [...profiles, draft] })
                setDraft(undefined)
              }}
            >
              {t('agents.profiles.save', 'Save')}
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
