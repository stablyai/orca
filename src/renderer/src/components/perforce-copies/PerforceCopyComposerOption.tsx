import { useEffect, useState } from 'react'
import { LoaderCircle, TriangleAlert } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import { isCopyPlatformUnsupported } from '../../../../shared/perforce/workspace-copy/workspace-copy-platform'
import type { WorkspaceCopyReadiness } from '../../../../shared/perforce/workspace-copy/workspace-copy-types'
import { isPerforceRepo } from '../../../../shared/repository/repo-kind'
import {
  checkPerforceCopyReadiness,
  perforceCopyChoiceKey,
  usePerforceCopyComposerChoiceStore
} from './perforce-copy-composer-choice'
import { PerforceCopyRequirement } from './PerforceCopyRequirement'
import { PerforceStreamPicker } from './PerforceStreamPicker'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

/** One line on where the copy goes, from the readiness check's own results. */
function ReadinessLine({
  readiness,
  failure,
  onRetry
}: {
  readiness: WorkspaceCopyReadiness | null
  failure: string | null
  onRetry: () => void
}) {
  if (failure) {
    // Why no "shares the folder": a create re-checks, and refuses if the host still does not answer.
    return (
      <p className="text-xs text-destructive">
        {translate(
          'perforce.copies.checkFailed',
          'Could not check the drive and Perforce: {{error}}',
          {
            error: failure
          }
        )}{' '}
        <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={onRetry}>
          {translate('perforce.copies.checkAgain', 'Check again')}
        </Button>
      </p>
    )
  }
  if (!readiness) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <LoaderCircle className="size-3.5 animate-spin" />
        {translate('perforce.copies.checkingDrive', 'Checking the drive and Perforce…')}
      </p>
    )
  }
  if (readiness.problems.length > 0) {
    return (
      <p className="text-xs text-destructive">
        {readiness.problems.join(' ')}{' '}
        {translate(
          'perforce.copies.sharesFolderInstead',
          'This workspace will share the project folder instead of getting its own copy.'
        )}
      </p>
    )
  }
  const facts = [
    readiness.blockCloning === 'verified'
      ? translate('perforce.copies.blockCloningVerified', 'Block cloning verified')
      : null,
    readiness.fileSystemFreeBytes !== null
      ? translate('perforce.copies.freeOnDrive', '{{size}} free', {
          size: gb(readiness.fileSystemFreeBytes)
        })
      : null,
    readiness.copiesDir
      ? translate('perforce.copies.copiesGoIn', 'copies go in {{folder}}', {
          folder: readiness.copiesDir
        })
      : null
  ].filter(Boolean)
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <p className="break-words">{facts.join(' · ')}</p>
      {readiness.warnings.map((warning) => (
        <p key={warning} className="flex gap-1.5">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          {warning}
        </p>
      ))}
    </div>
  )
}

/**
 * Create from, for a Perforce project: each new workspace is a Perforce copy on a stream of its own,
 * as each new Git workspace is a worktree on a branch of its own. Renders nothing for other projects.
 */
export function PerforceCopyComposerOption({
  repoId,
  hostId = null
}: {
  repoId: string
  hostId?: ExecutionHostId | null
}) {
  const isPerforce = useAppStore((s) => {
    const repo = findRepoForHost(s.repos, repoId, { hostId, settings: s.settings })
    return repo ? isPerforceRepo(repo) : false
  })
  const choiceKey = perforceCopyChoiceKey(repoId, hostId)
  const choice = usePerforceCopyComposerChoiceStore((s) => s.byRepo[choiceKey])
  const setChoice = usePerforceCopyComposerChoiceStore((s) => s.setChoice)
  const [readiness, setReadiness] = useState<WorkspaceCopyReadiness | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  // Only an answer from the host says it cannot make copies; a failed check is shown as an error.
  const [unsupported, setUnsupported] = useState<{ windows: boolean } | null>(null)

  useEffect(() => {
    if (!isPerforce) {
      return
    }
    let cancelled = false
    setReadiness(null)
    setFailure(null)
    setUnsupported(null)
    void checkPerforceCopyReadiness(repoId, hostId, { wake: attempt > 0 }).then((result) => {
      if (cancelled) {
        return
      }
      setReadiness(result.ok ? result.value : null)
      setFailure(result.ok ? null : result.error)
      setUnsupported(
        result.ok && isCopyPlatformUnsupported(result.value)
          ? { windows: result.value.windowsBuild !== null }
          : null
      )
    })
    return () => {
      cancelled = true
    }
  }, [isPerforce, repoId, hostId, attempt])

  if (!isPerforce) {
    return null
  }
  if (unsupported) {
    // No copy can be made here, so there is no stream to pick either.
    return <PerforceCopyRequirement unavailableHere showSetupLink={unsupported.windows} />
  }
  return (
    <div className="min-w-0 space-y-1.5">
      <PerforceStreamPicker
        repoId={repoId}
        hostId={hostId}
        value={choice?.stream ?? { kind: 'child' }}
        onChange={(stream) => setChoice(choiceKey, { stream })}
      />
      <ReadinessLine
        readiness={readiness}
        failure={failure}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    </div>
  )
}
