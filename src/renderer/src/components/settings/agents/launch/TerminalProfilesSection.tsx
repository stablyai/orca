import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  useTerminalProfiles,
  validProfile,
  parseEnvironment,
  type TerminalProfile
} from '@/components/agent/launch-menu/terminal-profiles'

export function TerminalProfilesSection({
  environmentId
}: {
  environmentId: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const { key, profiles, save } = useTerminalProfiles(environmentId)
  const [edit, setEdit] = useState<{ owner: string; draft: TerminalProfile } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  if (!key) {
    return null
  }
  const draft = edit?.owner === key ? edit.draft : null
  const existing = profiles.find((p) => p.id === draft?.id)
  const update = (next: TerminalProfile[]) => {
    if (!save(next)) {
      toast.error(
        t(
          'agentLaunch.profiles.saveError',
          'Could not save changes. Reopen the settings and try again.'
        )
      )
      return
    }
    setEdit(null)
  }
  function open(owner: string, p: TerminalProfile): void {
    setConfirmDelete(false)
    setEdit({ owner, draft: p })
  }
  const add = t('agentLaunch.profiles.add', 'Add profile')
  const editLabel = t('agentLaunch.profiles.edit', 'Edit profile')
  const duplicate =
    !!draft &&
    profiles.some(
      (p) => p.id !== draft.id && p.name.toLowerCase() === draft.name.trim().toLowerCase()
    )
  return (
    <SettingsGroup
      title={t('agentLaunch.profiles.title', 'Terminal agent profiles')}
      description={t(
        'agentLaunch.profiles.description',
        'Add a launcher to the + menu for this host. Profiles are saved on this device.'
      )}
      action={
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            open(key, {
              id: createNonSecureContextUuid(),
              name: '',
              base: null,
              icon: '',
              command: '',
              args: '',
              environment: '',
              enabled: true
            })
          }
        >
          {add}
        </Button>
      }
    >
      {profiles.map((p) => (
        <div data-settings-row="" className="flex items-center gap-3 py-3" key={p.id}>
          {p.icon ? (
            <span className="w-5 truncate text-center">{p.icon}</span>
          ) : (
            <AgentIcon agent={p.base} size={16} />
          )}
          <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
          <Button variant="ghost" size="sm" onClick={() => open(key, p)}>
            {t('agentLaunch.profiles.editButton', 'Edit')}
          </Button>
          <Switch
            aria-label={p.name}
            checked={p.enabled}
            onCheckedChange={(enabled) =>
              update(profiles.map((x) => (x.id === p.id ? { ...x, enabled } : x)))
            }
          />
        </div>
      ))}
      {draft && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) {
              setEdit(null)
            }
          }}
        >
          <DialogContent scrollable className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{existing ? editLabel : add}</DialogTitle>
              <DialogDescription>
                {t(
                  'agentLaunch.profiles.help',
                  'The command runs in the selected workspace. Use trusted shell syntax. Values are saved in plain text, so keep secrets in your launcher.'
                )}
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault()
                if (!validProfile(draft) || duplicate) {
                  return
                }
                const next = {
                  ...draft,
                  name: draft.name.trim(),
                  icon: draft.icon.trim(),
                  command: draft.command.trim(),
                  args: draft.args.trim()
                }
                update(
                  existing
                    ? profiles.map((p) => (p.id === next.id ? next : p))
                    : [...profiles, next]
                )
              }}
            >
              <div className="grid gap-2">
                <Label htmlFor="profile-name">{t('agentLaunch.profiles.name', 'Name')}</Label>
                <Input
                  id="profile-name"
                  autoFocus
                  maxLength={80}
                  value={draft.name}
                  onChange={(e) => open(key, { ...draft, name: e.target.value })}
                />
              </div>
              {duplicate && (
                <p role="alert" className="text-sm text-destructive">
                  {t('agentLaunch.profiles.duplicate', 'Choose a different profile name.')}
                </p>
              )}
              <div className="space-y-2">
                <Label htmlFor="profile-base">{t('agentLaunch.profiles.base', 'Base agent')}</Label>
                <Select
                  value={draft.base ?? 'terminal'}
                  onValueChange={(value) => {
                    const entry = getAgentCatalog().find((a) => a.id === value)
                    const previous = getAgentCatalog().find((a) => a.id === draft.base)
                    open(key, {
                      ...draft,
                      base: entry?.id ?? null,
                      command:
                        !draft.command || draft.command === previous?.cmd
                          ? (entry?.cmd ?? '')
                          : draft.command
                    })
                  }}
                >
                  <SelectTrigger id="profile-base" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="terminal">
                      {t('agentLaunch.profiles.plain', 'Plain terminal')}
                    </SelectItem>
                    {getAgentCatalog().map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        <AgentIcon agent={a.id} />
                        {a.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="profile-icon">
                  {t('agentLaunch.profiles.icon', 'Icon (optional emoji)')}
                </Label>
                <Input
                  id="profile-icon"
                  maxLength={12}
                  value={draft.icon}
                  onChange={(e) => open(key, { ...draft, icon: e.target.value })}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="profile-command">
                  {t('agentLaunch.profiles.command', 'Launch command')}
                </Label>
                <Input
                  id="profile-command"
                  variant="code"
                  value={draft.command}
                  onChange={(e) => open(key, { ...draft, command: e.target.value })}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="profile-args">{t('agentLaunch.profiles.args', 'Arguments')}</Label>
                <Input
                  id="profile-args"
                  variant="code"
                  value={draft.args}
                  onChange={(e) => open(key, { ...draft, args: e.target.value })}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="profile-env">
                  {t('agentLaunch.profiles.env', 'Environment variables')}
                </Label>
                <Textarea
                  id="profile-env"
                  variant="code"
                  rows={3}

                  value={draft.environment}
                  onChange={(e) => open(key, { ...draft, environment: e.target.value })}
                />
              </div>
              {!parseEnvironment(draft.environment) && (
                <p role="alert" className="text-sm text-destructive">
                  {t(
                    'agentLaunch.profiles.invalidEnv',
                    'Use one NAME=value per line. Names must be unique.'
                  )}
                </p>
              )}
              <DialogFooter>
                {existing && (
                  <Button
                    type="button"
                    variant="ghost-destructive"
                    className="mr-auto"
                    onClick={() =>
                      confirmDelete
                        ? update(profiles.filter((p) => p.id !== draft.id))
                        : setConfirmDelete(true)
                    }
                  >
                    {confirmDelete
                      ? t('agentLaunch.profiles.confirm', 'Confirm deletion')
                      : t('agentLaunch.profiles.remove', 'Delete')}
                  </Button>
                )}
                <Button type="button" variant="outline" onClick={() => setEdit(null)}>
                  {t('agentLaunch.profiles.cancel', 'Cancel')}
                </Button>
                <Button type="submit" disabled={!validProfile(draft) || duplicate}>
                  {t('agentLaunch.profiles.save', 'Save')}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </SettingsGroup>
  )
}
