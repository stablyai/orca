import { useState, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { useStructuredAgentSession } from '../session/structured/use-structured-agent-session'
import type { NativeChatHarnessSwitchControl } from '../session/options/structured/use-native-chat-harness-switch'
import { useHarnessSwitcherEntries } from '../session/options/controls/use-harness-switcher-entries'
import {
  candidates,
  route,
  result,
  stages,
  phases,
  type Choice,
  type Policy,
  type Run
} from './route'

type Props = {
  controller: ReturnType<typeof useStructuredAgentSession>
  harness: NativeChatHarnessSwitchControl
  allowSwitch: boolean
  blocked: boolean
}
export function AutopilotTrigger({ open }: { open: () => void }) {
  const t = useTranslate()
  return (
    <Button variant="ghost" size="sm" onClick={open}>
      {t('autopilot.title', 'Autopilot')}
    </Button>
  )
}
export function Autopilot(props: Props) {
  const [open, set] = useState(false)
  return (
    <div className="shrink-0 border-b border-border px-3 text-xs">
      {open ? (
        <Panel {...props} close={() => set(false)} />
      ) : (
        <AutopilotTrigger open={() => set(true)} />
      )}
    </div>
  )
}

function useLabels() {
  const t = useTranslate()
  const words: Record<string, string> = {
    Plan: t('autopilot.plan', 'Plan'),
    Implement: t('autopilot.implement', 'Implement'),
    Verify: t('autopilot.check', 'Verify'),
    Summarize: t('autopilot.summarize', 'Summarize'),
    Direct: t('autopilot.direct', 'Direct'),
    'Budget pressure': t('autopilot.pressure', 'Budget pressure'),
    'Preferred model': t('autopilot.preferred', 'Preferred model'),
    'Available fallback': t('autopilot.fallback', 'Available fallback'),
    'Single turn': t('autopilot.single', 'Single turn'),
    'Stage complexity': t('autopilot.complexity', 'Stage complexity')
  }
  return (word: string) => words[word] ?? word
}
function Panel({
  controller: c,
  harness,
  allowSwitch,
  blocked,
  close
}: Props & { close: () => void }) {
  const label = useLabels()
  const { entries } = useHarnessSwitcherEntries(harness, undefined)
  const available = candidates(entries)
  const busy =
    blocked ||
    !c.readCurrent ||
    c.isWorking ||
    c.sendsWait ||
    c.sendOut ||
    !!c.pending.length ||
    !!c.prompts.length ||
    !!harness.pendingSwitch ||
    harness.switching
  const active = useRef<{
    run: Run
    id: string
    pick: NonNullable<ReturnType<typeof route>>
    stopVersion: number
    before?: string
  } | null>(null)
  const [history, record] = useState<string[]>([])
  const [status, set] = useState('')
  const [running, start] = useState(false)
  const t = useTranslate()
  function finish(message: string) {
    active.current = null
    start(false)
    set(message)
  }
  function dispatch(run: Run) {
    const pick = route(run, available)
    if (!pick || busy || (!allowSwitch && pick.chosen.agent !== harness.activeAgent)) {
      finish(t('autopilot.hold', 'Paused. Check budget, available models and chat status.'))
      return
    }
    const job = {
      run,
      id: '',
      pick,
      stopVersion: c.readStopVersion(),
      before: c.latestTurn?.itemId
    }
    active.current = job
    start(true)
    set(
      [
        label(pick.stage),
        pick.chosen.label,
        pick.options.effort,
        label(pick.reason),
        `≈ ${run.spent} / ${run.policy.limit}`
      ]
        .filter(Boolean)
        .join(' · ')
    )
    const failed = () => {
      if (active.current === job) {
        finish(t('autopilot.failed', 'Stopped. Check delivery before retrying.'))
      }
    }
    if (
      !c.send(pick.text, [], {
        autopilot: true,
        callerKeepsText: true,
        targetSelection: { agent: pick.chosen.agent, options: pick.options },
        onCreated: (id) => {
          job.id = id
        },
        onSettled: (o) => {
          if (o !== 'recorded') {
            failed()
          }
        }
      })
    ) {
      failed()
    }
  }
  useEffect(() => {
    const job = active.current
    if (!job) {
      return
    }
    const { run, pick, id, before } = job
    const turn = c.latestTurn
    const submission = c.liveSubmissions.find((s) => s.clientMessageId === id)
    const stop = () =>
      finish(t('autopilot.stopped', 'Stopped. Review the last turn before continuing.'))
    if (
      submission?.dispatchState === 'rejected' ||
      submission?.notAnswered ||
      submission?.answeredInTurn ||
      job.stopVersion !== c.readStopVersion() ||
      c.stopPressed ||
      harness.pendingSwitch ||
      c.status === 'error' ||
      c.catchUpFailed
    ) {
      return stop()
    }
    if (!id || !turn || turn.itemId === before) {
      return
    }
    const outcome = result(turn, id, c.liveJournalItems, pick.stage, pick.remaining.length === 0)
    if (outcome === undefined) {
      if (turn.turn.state !== 'running') {
        stop()
      }
      return
    }
    if (!outcome) {
      return stop()
    }
    if (busy) {
      return
    }
    active.current = null
    const spent = run.spent + Math.max(pick.estimate + outcome.outputEstimate, outcome.tokens)
    record((previous) => [
      ...previous,
      `${status} · ${t('autopilot.reported', 'Last response tokens')} ${outcome.tokens || '—'}`
    ])
    if (pick.remaining.length === 0) {
      finish(`${t('autopilot.done', 'Finished')} · ≈ ${spent} / ${run.policy.limit}`)
      return
    }
    if (harness.activeAgent !== pick.chosen.agent) {
      return stop()
    }
    dispatch({
      ...run,
      first: run.first ?? pick.chosen.key,
      spent,
      phases: pick.remaining,
      previous: pick.chosen.key,
      facts: { ...run.facts, [pick.stage]: outcome.fact }
    })
  })
  return (
    <div className="scrollbar-sleek max-h-[40vh] overflow-auto py-2">
      <div className="flex items-center justify-between gap-2">
        <strong>{t('autopilot.title', 'Autopilot')}</strong>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            active.current = null
            close()
          }}
        >
          {running
            ? t('autopilot.manual', 'Take over after current turn')
            : t('autopilot.close', 'Close')}
        </Button>
      </div>
      {history.map((line) => (
        <p className="break-words text-muted-foreground" key={line}>
          {line}
        </p>
      ))}
      {status && (
        <p role="status" className="break-words py-2 text-muted-foreground">
          {status}
        </p>
      )}
      <div hidden={running}>
        <Settings
          choices={available}
          origin={harness.activeAgent}
          allowSwitch={allowSwitch}
          busy={busy}
          submit={(run) => {
            if (!active.current) {
              record([])
              dispatch(run)
            }
          }}
        />
      </div>
    </div>
  )
}
export function Settings({
  choices,
  origin,
  allowSwitch,
  busy,
  submit
}: {
  choices: Choice[]
  origin: string
  allowSwitch: boolean
  busy: boolean
  submit: (run: Run) => void
}) {
  const t = useTranslate()
  const label = useLabels()
  const tiers = [
    t('autopilot.lite', 'Lite'),
    t('autopilot.standard', 'Standard'),
    t('autopilot.flagship', 'Flagship')
  ]
  const [brief, edit] = useState('')
  const [policy, update] = useState<Policy>({
    cross: false,
    verify: true,
    limit: 32000,
    ceiling: 1,
    ranks: {},
    preferred: {}
  })
  const pool = choices
    .filter((c) => c.agent === origin || (allowSwitch && policy.cross))
    .map((c) => ({ ...c, tier: policy.ranks[c.key] ?? c.tier }))
  const run = {
    origin,
    policy,
    pool,
    brief: brief.trim(),
    phases: phases(brief, policy.verify),
    facts: {},
    spent: 0
  }
  const preview = route(run, pool)
  const select = 'min-w-0 rounded border border-border bg-background p-1'
  return (
    <div className="grid gap-2">
      <Textarea
        aria-label={t('autopilot.brief', 'Task and constraints')}
        placeholder={t('autopilot.brief', 'Task and constraints')}
        value={brief}
        maxLength={4000}
        onChange={(e) => edit(e.target.value)}
      />
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1">
          {t('autopilot.ceiling', 'Tier ceiling')}
          <select
            className={select}
            value={policy.ceiling}
            onChange={(e) => update({ ...policy, ceiling: Number(e.target.value) })}
          >
            {tiers.map((x, i) => (
              <option key={x} value={i}>
                {x}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          {t('autopilot.limit', 'Est. token budget')}
          <Input
            type="number"
            min={1}
            value={policy.limit}
            onChange={(e) => update({ ...policy, limit: Number(e.target.value) })}
          />
        </label>
      </div>
      {allowSwitch && (
        <label>
          <input
            type="checkbox"
            checked={policy.cross}
            onChange={(e) => update({ ...policy, cross: e.target.checked })}
          />{' '}
          {t(
            'autopilot.cross',
            'Allow other listed agents to access this workspace, brief and stage summaries. This can change the chat agent.'
          )}
        </label>
      )}
      <label>
        <input
          type="checkbox"
          checked={policy.verify}
          onChange={(e) => update({ ...policy, verify: e.target.checked })}
        />{' '}
        {t('autopilot.verify', 'Verify after implementation')}
      </label>
      {stages.map((stage) => (
        <label key={stage} className="grid grid-cols-[6rem_1fr] items-center">
          {label(stage)}
          <select
            className={select}
            value={policy.preferred[stage] ?? ''}
            onChange={(e) =>
              update({
                ...policy,
                preferred: { ...policy.preferred, [stage]: e.target.value || undefined }
              })
            }
          >
            <option value="">{t('autopilot.auto', 'Auto')}</option>
            {pool
              .filter((c) => c.tier <= policy.ceiling)
              .map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
          </select>
        </label>
      ))}
      <details>
        <summary>
          {t('autopilot.ranks', 'Adjust model tiers')} ({pool.length})
        </summary>
        {pool.map((c) => (
          <label key={c.key} className="flex items-center justify-between gap-2 py-1">
            <span className="truncate">{c.label}</span>
            <select
              className={select}
              value={c.tier}
              onChange={(e) =>
                update({ ...policy, ranks: { ...policy.ranks, [c.key]: Number(e.target.value) } })
              }
            >
              {tiers.map((x, i) => (
                <option key={x} value={i}>
                  {x}
                </option>
              ))}
            </select>
          </label>
        ))}
      </details>
      <p className="text-muted-foreground">
        {preview
          ? [run.phases.map(label).join(' → '), preview.chosen.label, label(preview.reason)].join(
              ' · '
            )
          : t('autopilot.noPick', 'No eligible model within budget.')}
      </p>
      <Button size="sm" disabled={busy || !run.brief || !preview} onClick={() => submit(run)}>
        {t('autopilot.run', 'Run with Autopilot')}
      </Button>
    </div>
  )
}
