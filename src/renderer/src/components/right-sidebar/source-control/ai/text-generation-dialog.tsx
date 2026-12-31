import { textGenerationErrorText } from '@/lib/text-generation/text-generation-error-copy'
import React, { useMemo } from 'react'
import { TriangleAlert } from 'lucide-react'
import { useDialogFocusReturn } from '@/components/dismiss/use-dialog-focus-return'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  resolveSourceControlAiForOperation,
  type ResolvedSourceControlAiGenerationParams
} from '#shared/source-control/ai/source-control-ai-operation-resolution'
import type { SourceControlTextActionId } from '#shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlRenderSettings } from '../listing/use-worktree-context'
import type { Repo } from '#shared/repository/repo-types'
import type { SourceControlAiWriteTarget } from '#shared/source-control/ai/settings/source-control-ai-recipe-save'
import { sourceControlTextGenerationDefaultsMatchTarget } from './text-generation-defaults'
import {
  SourceControlTextGenerationDialogForm,
  type SourceControlTextGenerationSaveTarget
} from './text-generation-dialog-form'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'

type SourceControlTextGenerationBaseDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  settings: SourceControlRenderSettings | null
  repo?: Pick<Repo, 'id' | 'sourceControlAi'> | null
  discoveryHostKey: string
  /** Omitted by workspace-less callers (Settings dry-run); `null` means "linked to nothing". */
  linkedIssue?: number | null
  onGenerate: (params: ResolvedSourceControlAiGenerationParams) => void
  onSaveDefaults: (
    target: SourceControlAiWriteTarget,
    params: ResolvedSourceControlAiGenerationParams
  ) => Promise<void> | void
}

type SourceControlTextGenerationDialogProps = SourceControlTextGenerationBaseDialogProps & {
  actionId: SourceControlTextActionId
  title: string
  description: string
  generateLabel: string
}

function savedRecipeMessage(
  actionId: SourceControlTextActionId,
  scope: 'repo' | 'global',
  t: Translate = translate
): string {
  switch (actionId) {
    case 'commitMessage':
      return scope === 'repo'
        ? t(
            'sourceControl.textGeneration.savedCommitRecipeRepo',
            'Saved commit-message recipe for this repository.'
          )
        : t(
            'sourceControl.textGeneration.savedCommitRecipeGlobal',
            'Saved commit-message recipe as a global default.'
          )
    case 'pullRequest':
      return scope === 'repo'
        ? t(
            'sourceControl.textGeneration.savedReviewRecipeRepo',
            'Saved hosted-review recipe for this repository.'
          )
        : t(
            'sourceControl.textGeneration.savedReviewRecipeGlobal',
            'Saved hosted-review recipe as a global default.'
          )
    case 'branchName':
      return scope === 'repo'
        ? t(
            'sourceControl.textGeneration.savedBranchRecipeRepo',
            'Saved branch-name recipe for this repository.'
          )
        : t(
            'sourceControl.textGeneration.savedBranchRecipeGlobal',
            'Saved branch-name recipe as a global default.'
          )
  }
}

export function SourceControlTextGenerationDialog({
  actionId,
  title,
  description,
  generateLabel,
  open,
  onOpenChange,
  settings,
  repo,
  discoveryHostKey,
  linkedIssue,
  onGenerate,
  onSaveDefaults
}: SourceControlTextGenerationDialogProps): React.JSX.Element {
  const t = useTranslate()
  const returnFocus = useDialogFocusReturn(open)
  const languageRevision = useUiLanguageRevision()
  const resolved = useMemo(
    () =>
      settings
        ? resolveSourceControlAiForOperation({
            settings,
            repo: repo ?? null,
            operation: actionId,
            discoveryHostKey
          })
        : {
            ok: false as const,
            error: t(
              'auto.components.right.sidebar.SourceControlTextGenerationDialog.d054d5e0a0',
              'Settings are not loaded.'
            )
          },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
    [actionId, discoveryHostKey, repo, settings, languageRevision, t]
  )
  const baseParams = resolved.ok ? resolved.value.params : null
  const saveTargets: SourceControlTextGenerationSaveTarget[] = repo?.id
    ? [
        {
          target: { type: 'repo', repoId: repo.id },
          label: t(
            'auto.components.right.sidebar.SourceControlTextGenerationDialog.5959da1e4d',
            'Save for this repository only'
          ),
          successMessage: savedRecipeMessage(actionId, 'repo', t)
        },
        {
          target: { type: 'global' },
          label: t(
            'auto.components.right.sidebar.SourceControlTextGenerationDialog.7f1ec309a4',
            'Save as default for all repositories'
          ),
          successMessage: savedRecipeMessage(actionId, 'global', t)
        }
      ]
    : [
        {
          target: { type: 'global' },
          label: t(
            'auto.components.right.sidebar.SourceControlTextGenerationDialog.c5b7fa7cb6',
            'Save as global default'
          ),
          successMessage: savedRecipeMessage(actionId, 'global', t)
        }
      ]
  const recipeVersion = (params: ResolvedSourceControlAiGenerationParams | null): string =>
    JSON.stringify([
      actionId,
      discoveryHostKey,
      repo?.id,
      params?.agentId,
      params?.commandInputTemplate?.trim(),
      params?.agentArgs?.trim() ?? '',
      params?.customAgentCommand ?? ''
    ])
  const version = open ? recipeVersion(baseParams) : 'closed'
  const [form, setForm] = React.useState({ version, key: 0 })
  const [hasUnsavedDraft, setHasUnsavedDraft] = React.useState(false)
  const [submitted, setSubmitted] = React.useState<{
    version: string
    target: SourceControlAiWriteTarget
    params: ResolvedSourceControlAiGenerationParams
  } | null>(null)
  // Only our own save should preserve the draft and confirmation across a recipe refresh.
  if (form.version !== version) {
    const ownSave = submitted?.version === version
    setForm({ version, key: ownSave ? form.key : form.key + 1 })
    setSubmitted(null)
  } else if (
    submitted &&
    sourceControlTextGenerationDefaultsMatchTarget({ ...submitted, actionId, settings, repo })
  ) {
    // A repository override can mask a successful global save.
    setSubmitted(null)
  }

  const saveDefaults: SourceControlTextGenerationBaseDialogProps['onSaveDefaults'] = async (
    target,
    params
  ) => {
    const saving = { target, params, version: recipeVersion(params) }
    setSubmitted(saving)
    try {
      await onSaveDefaults(target, params)
    } catch (error) {
      setSubmitted((current) => (current === saving ? null : current))
      throw error
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="min-w-0 overflow-x-hidden sm:max-w-2xl"
        onInteractOutside={preventOutsideDismissWhenDirty(() => hasUnsavedDraft)}
        onCloseAutoFocus={returnFocus}
      >
        <DialogHeader>
          <DialogTitle className="text-sm">{title}</DialogTitle>
          <DialogDescription className="text-xs">{description}</DialogDescription>
        </DialogHeader>

        {!resolved.ok ? (
          <p className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <TriangleAlert className="mt-px size-3.5 shrink-0" />
            {textGenerationErrorText(resolved)}
          </p>
        ) : null}

        <SourceControlTextGenerationDialogForm
          key={form.key}
          actionId={actionId}
          generateLabel={generateLabel}
          settings={settings}
          repo={repo ?? null}
          baseParams={baseParams}
          linkedIssue={linkedIssue}
          saveTargets={saveTargets}
          onGenerate={onGenerate}
          onOpenChange={onOpenChange}
          onUnsavedDraftChange={setHasUnsavedDraft}
          onSaveDefaults={saveDefaults}
        />
      </DialogContent>
    </Dialog>
  )
}
