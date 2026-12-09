import React, { useRef, useState } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import type {
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { normalizeChartSlug } from '../../../../../shared/orchestration/charts/chart-slug'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { DialogError } from '@/components/ui/dialog-parts'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { autoLayoutChartBlueprint } from './chart-auto-layout'
import { rpcDraftChart } from './chart-rpc-client'

const AI_EXAMPLE_PROMPTS = [
  'Planner breaks the task into steps, Coder implements in a new branch, Reviewer audits with max 2 reject rounds, Verifier runs tests.',
  'Engineering Director delegates backend API and frontend UI specialists in separate child worktrees, plus a QA lead.'
] as const

type DescribeChartDialogProps = {
  open: boolean
  shape: ChartShape
  initialName?: string
  target: RuntimeClientTarget
  worktreeId?: string
  onOpenChange: (open: boolean) => void
  onDraftApplied: (blueprint: OrchestrationChartBlueprint) => void
}

export function DescribeChartDialog({
  open,
  shape,
  initialName,
  target,
  worktreeId,
  onOpenChange,
  onDraftApplied
}: DescribeChartDialogProps): React.JSX.Element {
  const t = useTranslate()
  const cliChoices = [
    { value: 'auto', label: t('orchestrationCharts.ai.cliAuto', 'Orca default CLI') },
    { value: 'claude', label: t('orchestrationCharts.agent.claude', 'Claude') },
    { value: 'antigravity', label: t('orchestrationCharts.agent.antigravity', 'Antigravity') },
    { value: 'dsh', label: t('orchestrationCharts.agent.dsh', 'DSH') }
  ] as const
  const [prompt, setPrompt] = useState('')
  const [agentId, setAgentId] = useState<string>('auto')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && busy) {
      abortRef.current?.abort()
    }
    onOpenChange(nextOpen)
  }

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanPrompt = prompt.trim()
    if (!cleanPrompt || busy) {
      return
    }
    setError(null)
    setBusy(true)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const result = await rpcDraftChart(
        target,
        {
          prompt: cleanPrompt,
          shape,
          ...(agentId !== 'auto' ? { agentId } : {}),
          worktreeId
        },
        controller.signal
      )
      if (!result.ok) {
        if (!result.canceled) {
          setError(result.error)
        }
      } else {
        const laidOut = autoLayoutChartBlueprint(result.blueprint)
        const trimmedName = initialName?.trim()
        const named = trimmedName
          ? { ...laidOut, name: trimmedName, slug: normalizeChartSlug(trimmedName) }
          : laidOut
        onDraftApplied(named)
        onOpenChange(false)
        setPrompt('')
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : String(err))
      }
    }
    abortRef.current = null
    setBusy(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <Sparkles className="size-4" />
              {t('orchestrationCharts.ai.title', 'Describe team with AI')}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'orchestrationCharts.ai.steps',
              '1. Describe it → 2. Draft on canvas → 3. Review & start team.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleGenerate(e)} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="describe-chart-prompt">
              {t('orchestrationCharts.ai.promptLabel', 'Team description ({{shape}})', { shape })}
            </Label>
            <Textarea
              id="describe-chart-prompt"
              rows={4}
              disabled={busy}
              value={prompt}
              placeholder={t(
                'orchestrationCharts.ai.placeholder',
                'Describe the roles, which agents to use, worktree isolation, and review gates...'
              )}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {AI_EXAMPLE_PROMPTS.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={busy}
                onClick={() => setPrompt(chip)}
                className="rounded-md border border-border bg-muted/40 px-2 py-1 text-left text-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
              >
                {chip}
              </button>
            ))}
          </div>

          <div className="space-y-1.5">
            <Label>{t('orchestrationCharts.ai.cliLabel', 'Generator CLI')}</Label>
            <Select disabled={busy} value={agentId} onValueChange={setAgentId}>
              <SelectTrigger className="w-full" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {cliChoices.map((c) => (
                  <SelectItem key={c.value} value={c.value}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {error ? <DialogError>{error}</DialogError> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => (busy ? abortRef.current?.abort() : onOpenChange(false))}
            >
              {busy
                ? t('orchestrationCharts.ai.stop', 'Cancel request')
                : t('components.ui.dialog.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={busy || !prompt.trim()}>
              {busy ? (
                <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              {busy
                ? t('orchestrationCharts.ai.drafting', 'Drafting chart…')
                : t('orchestrationCharts.ai.generate', 'Draft on canvas')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
