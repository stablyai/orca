// @protected-copy scope=file
import { useId, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { isBranchNameValid } from '#shared/git/branch-switch-target'

export type ContinueWorkspace = {
  id: string
  instanceId?: string
  wslDistro?: string
  path: string
  branch: string
  label: string
  repoId: string
}
export type ContinueCatalog = {
  source: ContinueWorkspace
  destinations: ContinueWorkspace[]
  canCreate: boolean
}
export type ContinueChoice =
  | { kind: 'workspace'; destination: ContinueWorkspace; confirmed: boolean }
  | { kind: 'branch' | 'new'; branch: string }

export function ContinueChatPicker({
  catalog,
  onCancel,
  onContinue
}: {
  catalog: ContinueCatalog
  onCancel: () => void
  onContinue: (choice: ContinueChoice, moveTab: boolean) => Promise<void>
}) {
  const t = useTranslate()
  const { source, destinations, canCreate } = catalog
  const [mode, setMode] = useState<'workspace' | 'branch' | 'new'>(
    destinations.length || !canCreate ? 'workspace' : 'new'
  )
  const [id, setId] = useState(destinations[0]?.id ?? '')
  const [confirmed, setConfirmed] = useState(false)
  const [name, setName] = useState('')
  const [moveTab, setMoveTab] = useState(false)
  const moveId = useId()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string>()
  const pending = useRef(false)
  const destination = destinations.find((row) => row.id === id)
  const crossProject = destination && destination.repoId !== source.repoId
  const branch = name.trim()
  const { checkedOut, valid } = validateDestination(mode, catalog, branch, destination, confirmed)
  const modeId = useId()
  const fieldId = useId()
  const confirmId = useId()
  async function submit() {
    if (!valid || pending.current) {
      return
    }
    pending.current = true
    setWorking(true)
    setError(undefined)
    try {
      if (mode === 'workspace') {
        if (destination) {
          await onContinue({ kind: mode, destination, confirmed }, moveTab)
        }
      } else {
        await onContinue({ kind: mode, branch }, moveTab)
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : t('chat.continue.error', 'Could not continue the chat.')
      )
    }
    pending.current = false
    setWorking(false)
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      {canCreate && (
        <div className="space-y-2">
          <Label htmlFor={modeId}>{t('chat.continue.destination', 'Destination')}</Label>
          <Select
            disabled={working}
            value={mode}
            onValueChange={(next) => {
              if (next === 'new' || next === 'branch' || next === 'workspace') {
                setMode(next)
                setError(undefined)
                setConfirmed(false)
              }
            }}
          >
            <SelectTrigger id={modeId} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="workspace" disabled={!destinations.length}>
                {t('chat.continue.workspace', 'Existing workspace')}
              </SelectItem>
              <SelectItem value="branch">
                {t('chat.continue.branch', 'Existing local branch in a new worktree')}
              </SelectItem>
              <SelectItem value="new">
                {t('chat.continue.new', 'New branch and worktree')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      {mode === 'workspace' ? (
        destination ? (
          <div className="space-y-2">
            <Label htmlFor={fieldId}>{t('chat.continue.choose', 'Workspace')}</Label>
            <Select
              disabled={working}
              value={id}
              onValueChange={(next) => {
                setId(next)
                setConfirmed(false)
                setError(undefined)
              }}
            >
              <SelectTrigger id={fieldId} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {destinations.map((row) => (
                  <SelectItem key={row.id} value={row.id}>
                    {row.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="break-all font-mono text-xs text-muted-foreground">{destination.path}</p>
            {crossProject && (
              <div className="flex items-start gap-2 pt-2">
                <Checkbox
                  id={confirmId}
                  checked={confirmed}
                  disabled={working}
                  onCheckedChange={(value) => setConfirmed(value === true)}
                />
                <Label htmlFor={confirmId} variant="control">
                  {t(
                    'chat.continue.permission',
                    'Copy this conversation into a different project, including any sensitive details in its history.'
                  )}
                </Label>
              </div>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t('chat.continue.empty', 'Open another local workspace in Orca to continue there.')}
          </p>
        )
      ) : (
        <BranchField
          mode={mode}
          name={name}
          working={working}
          valid={!!valid}
          base={source.branch}
          checkedOut={checkedOut}
          onChange={(value) => {
            setName(value)
            setError(undefined)
          }}
          onPick={(row) => {
            setMode('workspace')
            setId(row.id)
            setConfirmed(false)
            setError(undefined)
          }}
        />
      )}
      <div className="flex items-start gap-2">
        <Checkbox
          id={moveId}
          disabled={working}
          checked={moveTab}
          onCheckedChange={(value) => setMoveTab(value === true)}
        />
        <Label htmlFor={moveId} variant="control">
          {t(
            'chat.continue.closeOriginal',
            'Close the original tab once the copy opens. The original stays in Session History.'
          )}
        </Label>
      </div>
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={working} onClick={onCancel}>
          {t('chat.continue.cancel', 'Cancel')}
        </Button>
        <Button type="submit" disabled={working || !valid}>
          {working
            ? t('chat.continue.pending', 'Opening…')
            : moveTab
              ? t('chat.continue.move', 'Move tab')
              : t('chat.continue.action', 'Fork with context')}
        </Button>
      </div>
    </form>
  )
}

function BranchField({
  mode,
  name,
  working,
  valid,
  base,
  checkedOut,
  onChange,
  onPick
}: {
  mode: 'branch' | 'new'
  name: string
  working: boolean
  valid: boolean
  base: string
  checkedOut?: ContinueWorkspace
  onChange: (name: string) => void
  onPick: (row: ContinueWorkspace) => void
}) {
  const t = useTranslate()
  const fieldId = useId()
  const branch = name.trim()
  return (
    <div className="space-y-2">
      <Label htmlFor={fieldId}>{t('chat.continue.name', 'Branch name')}</Label>
      <Input
        id={fieldId}
        value={name}
        disabled={working}
        aria-invalid={!!branch && !valid}
        onChange={(event) => onChange(event.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        {mode === 'branch'
          ? t(
              'chat.continue.branchInfo',
              'Use a local branch without an open worktree. Setup scripts are skipped.'
            )
          : t(
              'chat.continue.newInfo',
              'Starts from {{base}}. Uncommitted changes stay here. Setup scripts are skipped.',
              { base }
            )}
      </p>
      {checkedOut && (
        <div className="space-y-1">
          <p className="break-all font-mono text-xs">{checkedOut.path}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={working}
            onClick={() => onPick(checkedOut)}
          >
            {t('chat.continue.useWorkspace', 'Use existing workspace')}
          </Button>
        </div>
      )}
      {branch && !checkedOut && !valid && (
        <p role="alert" className="text-xs text-destructive">
          {t('chat.continue.invalid', 'Enter a valid branch name different from the current one.')}
        </p>
      )}
    </div>
  )
}

function validateDestination(
  mode: ContinueChoice['kind'],
  { source, destinations }: ContinueCatalog,
  branch: string,
  destination: ContinueWorkspace | undefined,
  confirmed: boolean
) {
  if (mode === 'workspace') {
    return { valid: !!destination && (destination.repoId === source.repoId || confirmed) }
  }
  const checkedOut = destinations.find(
    (row) => row.repoId === source.repoId && row.branch === branch && branch !== ''
  )
  return { checkedOut, valid: !checkedOut && isBranchNameValid(branch) && branch !== source.branch }
}
