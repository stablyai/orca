import { errorMessage } from '#shared/errors/error-message'
import { useContext, useEffect, useId, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import type { WorkerStartPlaces } from '../../../../../../../shared/orchestration/fleet-dashboard/worker-move-targets'
import {
  pickWorkerStartAgent,
  pickWorkerStartChoice,
  workerAgentLabel,
  workerStartChoices
} from '../../../../../../../shared/orchestration/fleet-dashboard/worker-start-choices'
import { WorkerDockStartContext } from './worker-dock-move'

/** The Workers panel's "New worker": asks what it should do, where it runs and on which agent,
 *  then starts it as this chat. */
export function WorkerDockNewWorker() {
  const t = useTranslate()
  const starter = useContext(WorkerDockStartContext)
  const [open, setOpen] = useState(false)
  if (!starter) {
    return null
  }
  return (
    <>
      <Button variant="ghost" size="xs" className="shrink-0" onClick={() => setOpen(true)}>
        <Plus className="size-3" />
        {t('components.native-chat.workerDock.newWorker', 'New worker')}
      </Button>
      {open ? <WorkerDockNewWorkerDialog onClose={() => setOpen(false)} /> : null}
    </>
  )
}

export function WorkerDockNewWorkerDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslate()
  const starter = useContext(WorkerDockStartContext)
  const specId = useId()
  const placeId = useId()
  const agentId = useId()
  const [spec, setSpec] = useState('')
  // undefined while the hosts load: Start waits, so it never starts here before the default shows.
  const [places, setPlaces] = useState<WorkerStartPlaces | null | undefined>(undefined)
  const [remembered] = useState(() => starter?.remembered() ?? null)
  const [placeKey, setPlaceKey] = useState<string | null>(null)
  const [agentPick, setAgentPick] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void starter?.loadPlaces().then(
      (read) => live && setPlaces(read),
      () => live && setPlaces(null)
    )
    return () => {
      live = false
    }
  }, [starter])
  const choices = useMemo(() => workerStartChoices(t, places ?? null), [t, places])
  const choice =
    choices.find((c) => c.key === placeKey && c.disabled === null) ??
    pickWorkerStartChoice(choices, remembered?.place)
  const agents = choice?.agents ?? null
  const agent = pickWorkerStartAgent(agents, agentPick ?? remembered?.agent)
  const run = () => {
    if (!starter || !choice || busy || places === undefined || !spec.trim()) {
      return
    }
    setBusy(true)
    setError(null)
    starter.start(spec.trim(), { on: choice.on, pool: choice.pool, agent }).then(
      () => {
        starter.remember({ place: choice.key, agent })
        onClose()
      },
      (value: unknown) => {
        setBusy(false)
        setError(errorMessage(value))
      }
    )
  }
  const ready = spec.trim().length > 0 && !busy && places !== undefined && choice !== null
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle>
            {t('components.native-chat.workerDock.newWorkerTitle', 'New worker')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.native-chat.workerDock.newWorkerHint',
              'It starts as a worker of this chat and reports back here.'
            )}
          </DialogDescription>
        </DialogHeader>
        <label htmlFor={specId} className="sr-only">
          {t('components.native-chat.workerDock.newWorkerTask', 'What should it do?')}
        </label>
        <Textarea
          id={specId}
          autoFocus
          rows={4}
          value={spec}
          placeholder={t('components.native-chat.workerDock.newWorkerTask', 'What should it do?')}
          onChange={(event) => setSpec(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              run()
            }
          }}
        />
        {choices.length > 1 ? (
          <div className="space-y-2">
            <Label id={placeId}>
              {t('components.native-chat.workerDock.startRunsOn', 'Runs on')}
            </Label>
            <Select value={choice?.key ?? ''} onValueChange={setPlaceKey}>
              <SelectTrigger size="sm" className="w-full" aria-labelledby={placeId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="max-h-72">
                {choices.map((c) => (
                  <SelectItem
                    key={c.key}
                    value={c.key}
                    disabled={c.disabled !== null}
                    description={[c.disabled, c.detail].filter(Boolean).join(' · ') || undefined}
                  >
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {agents && agent ? (
          <div className="space-y-2">
            <Label id={agentId}>{t('components.native-chat.workerDock.startAgent', 'Agent')}</Label>
            <Select value={agent} onValueChange={setAgentPick}>
              <SelectTrigger size="sm" className="w-full" aria-labelledby={agentId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="max-h-72">
                {agents.map((id) => (
                  <SelectItem key={id} value={id}>
                    {workerAgentLabel(id)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {error ? <DialogError>{error}</DialogError> : null}
        <DialogFooter>
          <DialogCancel onClick={onClose}>
            {t('components.native-chat.workerDock.newWorkerCancel', 'Cancel')}
          </DialogCancel>
          <Button type="button" size="sm" disabled={!ready} onClick={run}>
            {busy
              ? t('components.native-chat.workerDock.newWorkerStarting', 'Starting…')
              : t('components.native-chat.workerDock.newWorkerStart', 'Start worker')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
