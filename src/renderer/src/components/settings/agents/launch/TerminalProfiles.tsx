import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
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
  const workerFlag = draft?.name ? `--agent ${draft.agent}@${draft.name}` : undefined
  const duplicate = draft && profiles.some((p) => p.name === draft.name && p.agent === draft.agent)
  return (
    <section className="space-y-2 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          {t('agentLaunch.profiles.title', 'Terminal profiles')}
        </h3>
        <Button
          size="sm"
          variant="outline"
          disabled={!!draft}
          onClick={() => setDraft({ agent: 'codex', name: '', config: '' })}
        >
          {t('agentLaunch.profiles.add', 'Add profile')}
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
            {t('agentLaunch.profiles.remove', 'Remove')}
          </Button>
        </div>
      ))}
      {draft && (
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-xs text-muted-foreground">
            {t(
              'agentLaunch.profiles.help',
              'Choose a local CLI configuration for a tab or worker. Keep API keys in the CLI configuration. Start the name with a letter or digit. Dots, underscores and hyphens are also allowed.'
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
                <SelectItem value="codex">{getAgentLabel('codex')}</SelectItem>
                <SelectItem value="claude">{getAgentLabel('claude')}</SelectItem>
              </SelectContent>
            </Select>
            <Input
              aria-label={t('agentLaunch.profiles.name', 'Profile name')}
              placeholder={t('agentLaunch.profiles.name', 'Profile name')}
              value={draft.name}
              maxLength={64}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>
          <label className="block text-xs">
            {draft.agent === 'codex'
              ? t('agentLaunch.profiles.codex', 'Codex profile name (--profile)')
              : t(
                  'agentLaunch.profiles.claude',
                  'Absolute path to a trusted Claude settings JSON file'
                )}
            <Input
              value={draft.config}
              onChange={(e) => setDraft({ ...draft, config: e.target.value.replaceAll('\\', '/') })}
            />
          </label>
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-muted-foreground">
              {duplicate
                ? t('agentLaunch.profiles.exists', 'This profile already exists.')
                : workerFlag}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setDraft(undefined)}>
              {t('agentLaunch.profiles.cancel', 'Cancel')}
            </Button>
            <Button
              size="sm"
              disabled={duplicate || !terminalProfileArgs(draft)}
              onClick={async () => {
                await updateSettings({ terminalProfiles: [...profiles, draft] })
                setDraft(undefined)
              }}
            >
              {t('agentLaunch.profiles.save', 'Save')}
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
