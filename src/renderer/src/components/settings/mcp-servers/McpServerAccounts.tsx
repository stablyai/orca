import React, { useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { BotToolSecretRows } from '@/components/bots/BotToolSecretRows'
import { botToolErrorMessage } from '@/components/bots/bot-tools-client'
import {
  addMcpServer,
  readMcpServerDetails,
  type McpServerView
} from '@/runtime/mcp-servers/mcp-servers-client'
import { freeBotToolName } from '../../../../../shared/bot-tools'
import {
  draftFromServer,
  botToolDraftError,
  botToolDraftInput,
  type BotToolDraft
} from '../../../../../shared/bots/bot-tool-draft'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useMountedRef } from '@/hooks/useMountedRef'

export function McpAccountPicker({
  accounts,
  value,
  label,
  onChange,
  allowOff = false,
  disabled = false
}: {
  accounts: readonly McpServerView[]
  value: string
  label: string
  onChange: (id: string) => void
  allowOff?: boolean
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} size="sm" className="max-w-60">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {allowOff ? (
          <SelectItem value="off">{t('settings.mcpServers.accounts.off', 'Off')}</SelectItem>
        ) : null}
        {accounts.map((account) => (
          <SelectItem key={account.id} value={account.id}>
            {account.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function McpServerAccounts({
  target,
  accounts,
  servers,
  server,
  editing,
  onSelect,
  onAdded,
  platform
}: {
  target: RuntimeClientTarget
  accounts: readonly McpServerView[]
  servers: readonly McpServerView[]
  server: McpServerView
  editing: boolean
  onSelect: (id: string) => void
  onAdded: (account: McpServerView) => void
  platform: NodeJS.Platform
}): React.JSX.Element {
  const t = useTranslate()
  const mounted = useMountedRef()
  const [draft, setDraft] = useState<BotToolDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const label = t('settings.mcpServers.accounts.title', 'Accounts')
  const add = t('settings.mcpServers.accounts.add', 'Add account')
  const taken = new Set(servers.map((entry) => entry.name))
  const run = (action: () => Promise<void>): void => {
    setBusy(true)
    void action()
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setBusy(false))
  }
  const open = (): void =>
    run(async () => {
      const { server: source } = await readMcpServerDetails(target, server.id)
      if (!('url' in source)) {
        return
      }
      const name = freeBotToolName(accounts[0].name, taken)
      // Only the header names carry over. A new account never reuses saved values.
      setDraft(
        draftFromServer({
          name,
          url: source.url,
          headers: Object.fromEntries(source.headers.map((row) => [row.key, '']))
        })
      )
    })
  const invalid =
    draft &&
    (taken.has(draft.name)
      ? t(
          'settings.mcpServers.custom.nameTaken',
          'A server named {{name}} already exists. Choose another name.',
          { name: draft.name }
        )
      : botToolDraftError(draft, platform, t))
  const save = (): void => {
    if (!draft || busy || invalid) {
      return
    }
    run(async () => {
      const added = await addMcpServer(target, {
        accountOf: server.id,
        config: botToolDraftInput(draft)
      })
      if (mounted.current) {
        setDraft(null)
        onAdded(added)
      }
    })
  }
  return (
    <SettingsGroup title={label}>
      <div data-settings-row="" className="flex min-h-12 items-center justify-between gap-3 py-2">
        {accounts.length > 1 ? (
          <McpAccountPicker
            accounts={accounts}
            label={label}
            value={server.id}
            onChange={onSelect}
            disabled={busy || editing}
          />
        ) : (
          <span className="truncate text-sm">{server.name}</span>
        )}
        <Button variant="outline" size="sm" disabled={busy || editing} onClick={open}>
          <Plus />
          {add}
        </Button>
      </div>
      <Dialog
        open={draft !== null}
        onOpenChange={(next) => {
          if (!next && !busy) {
            setDraft(null)
          }
        }}
      >
        {draft ? (
          <DialogContent>
            <DialogTitle>{add}</DialogTitle>
            <DialogDescription>
              {t(
                'settings.mcpServers.accounts.hint',
                'Choose a unique name. This account stays off until you assign it to a workspace.'
              )}
            </DialogDescription>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault()
                save()
              }}
            >
              <label className="block space-y-2 text-sm">
                <span>{t('settings.mcpServers.launch.name', 'Name')}</span>
                <Input
                  maxLength={64}
                  value={draft.name}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </label>
              {!server.signIn ? (
                <BotToolSecretRows
                  kind="header"
                  rows={draft.headers}
                  onChange={(headers) => setDraft({ ...draft, headers })}
                />
              ) : null}
              {invalid ? (
                <p role="alert" className="text-sm text-destructive">
                  {invalid}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDraft(null)}
                >
                  {t('settings.bots.tools.details.cancel', 'Cancel')}
                </Button>
                <Button type="submit" disabled={busy || !!invalid}>
                  {add}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        ) : null}
      </Dialog>
    </SettingsGroup>
  )
}
