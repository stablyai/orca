import React, { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  DistroWorktreeMovePlan,
  DistroWorktreeMoveResult
} from '#shared/wsl-move/distro-worktree-move-types'
import { WslDriveOfflineCommitHint } from './WslDriveOfflineCommitHint'
import { WslDriveWorktreeMoveDialog } from './WslDriveWorktreeMoveDialog'
import {
  closeChatsFirst,
  driveBlockedReason,
  worktreeMoveBlockerMessage,
  worktreeMoveProblem
} from './wsl-drive-worktree-move-copy'
import { wslDriveProjectBlockerMessage } from './wsl-drive-project-copy'

type CheckedPlan = Extract<DistroWorktreeMovePlan, { outcome: 'checked' }>

/** The workspaces a C:\ project has inside its distro: what keeps them there, or the move out. */
export function WslDriveWorktreeMoveCard({
  projectId,
  plan,
  runsWindowsGit,
  isChecking,
  hasOtherBlockers,
  offersLineEndings,
  onCheck,
  onResultCleared
}: {
  projectId: string
  plan: DistroWorktreeMovePlan
  /** Already on Git for Windows, so the move only brings the workspaces. */
  runsWindowsGit: boolean
  isChecking: boolean
  /** Git for Windows couldn't take the project over even with these moved. */
  hasOtherBlockers: boolean
  offersLineEndings: boolean
  onCheck: (options: { startDistro: boolean }) => Promise<void>
  /** What a move left behind is then shown by its saved notice. */
  onResultCleared: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  const [isConfirming, setIsConfirming] = useState(false)
  const [problem, setProblem] = useState<string[] | null>(null)
  if (plan.outcome === 'not-applicable') {
    return null
  }
  const reasons = plan.outcome === 'checked' ? reasonsToStay(plan, bridgeOffline, t) : []
  const onDrive = plan.outcome === 'checked' ? plan.onDrive : undefined
  const canMove = plan.outcome === 'checked' && reasons.length === 0 && !onDrive?.blocked.length
  const check = (startDistro: boolean): void => {
    if (problem) {
      setProblem(null)
      onResultCleared()
    }
    void onCheck({ startDistro })
  }
  const showResult = (result: DistroWorktreeMoveResult): void => {
    setIsConfirming(false)
    setProblem(worktreeMoveProblem(result, runsWindowsGit, t))
    void onCheck({ startDistro: false })
  }
  return (
    <div className="space-y-2 text-xs text-muted-foreground wrap-anywhere">
      {problem ? (
        <div role="alert" className="space-y-1 text-destructive">
          {[...new Set(problem)].map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      {plan.outcome === 'checked' ? (
        <p>{moveOffer(plan, runsWindowsGit, t)}</p>
      ) : (
        <p>{unknownPlanMessage(plan, t)}</p>
      )}
      {reasons.length > 0 ? (
        <>
          <p>
            {plan.outcome === 'checked' && plan.worktrees.length > 1
              ? t(
                  'wslDriveWorktreeMove.card.togetherOnly',
                  'All of them have to move together, and these can’t yet:'
                )
              : t('wslDriveWorktreeMove.card.notYet', 'It can’t move yet:')}
          </p>
          <WorkspaceReasons reasons={reasons} />
        </>
      ) : null}
      {onDrive?.blocked.length ? (
        <>
          <p>
            {t(
              'wslDriveWorktreeMove.card.driveBlocked',
              'Git for Windows can’t take over these workspaces on your Windows drive yet, so nothing can move:'
            )}
          </p>
          <WorkspaceReasons
            reasons={onDrive.blocked.map((record) => driveBlockedReason(record, t))}
          />
        </>
      ) : null}
      {canMove && onDrive ? (
        <p>
          {t(
            'wslDriveWorktreeMove.card.onDrive',
            'These workspaces are already on your Windows drive. They switch to Git for Windows with the move: {{paths}}',
            { paths: onDrive.paths.join(', ') }
          )}
        </p>
      ) : null}
      {canMove ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isChecking || hasOtherBlockers}
          onClick={() => setIsConfirming(true)}
        >
          {t('wslDriveWorktreeMove.card.move', 'Move to Windows…')}
        </Button>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isChecking}
          onClick={() => check(plan.outcome === 'distro-stopped')}
        >
          {plan.outcome === 'distro-stopped'
            ? t('components.native-chat.hostOutage.startDistro', 'Start {{distro}}', {
                distro: plan.distro
              })
            : t('wslDriveWorktreeMove.card.checkAgain', 'Check again')}
        </Button>
      )}
      {isConfirming && plan.outcome === 'checked' ? (
        <WslDriveWorktreeMoveDialog
          projectId={projectId}
          plan={plan}
          runsWindowsGit={runsWindowsGit}
          offersLineEndings={offersLineEndings}
          onCancel={() => setIsConfirming(false)}
          onNotMoved={showResult}
        />
      ) : null}
    </div>
  )
}

type Reason = { path: string; text: string; hint?: React.ReactNode }

function WorkspaceReasons({ reasons }: { reasons: readonly Reason[] }): React.JSX.Element {
  return (
    <ul className="list-disc space-y-1 pl-5">
      {reasons.map(({ path, text, hint }) => (
        <li key={path}>
          <span className="text-foreground">{path}</span>
          <br />
          {text}
          {hint}
        </li>
      ))}
    </ul>
  )
}

function moveOffer(
  { worktrees, distro }: CheckedPlan,
  runsWindowsGit: boolean,
  t: ReturnType<typeof useTranslate>
): string {
  return runsWindowsGit
    ? t(
        'wslDriveWorktreeMove.card.onWindowsGit',
        '{{count}} workspaces of this project are inside {{distro}}, where Git for Windows can’t use them. Orca can recreate them on your Windows drive. The old folders stay on disk; Orca deletes nothing in them.',
        {
          count: worktrees.length,
          distro,
          defaultValue_one:
            'One workspace of this project is inside {{distro}}, where Git for Windows can’t use it. Orca can recreate it on your Windows drive. The old folder stays on disk; Orca deletes nothing in it.'
        }
      )
    : t(
        'wslDriveWorktreeMove.card.text',
        '{{count}} workspaces of this project are inside {{distro}}, where Git for Windows can’t use them. Orca can recreate them on your Windows drive and switch this project to Git for Windows. The old folders stay on disk; Orca deletes nothing in them.',
        {
          count: worktrees.length,
          distro,
          defaultValue_one:
            'One workspace of this project is inside {{distro}}, where Git for Windows can’t use it. Orca can recreate it on your Windows drive and switch this project to Git for Windows. The old folder stays on disk; Orca deletes nothing in it.'
        }
      )
}

function reasonsToStay(
  { worktrees, chats, distro }: CheckedPlan,
  bridgeOffline: boolean,
  t: ReturnType<typeof useTranslate>
): Reason[] {
  return worktrees.flatMap((worktree) => {
    const { path } = worktree
    const openChats = chats?.filter((chat) => chat.isOpen && chat.path === path) ?? []
    const texts = [
      ...(worktree.canMove ? [] : [worktreeMoveBlockerMessage(worktree.blocker, t)]),
      ...(openChats.length > 0
        ? [
            closeChatsFirst(
              openChats.map(({ name }) => name),
              t
            )
          ]
        : [])
    ]
    const hint =
      bridgeOffline && !worktree.canMove && worktree.blocker.kind === 'uncommitted-changes' ? (
        <WslDriveOfflineCommitHint distro={distro} path={path} />
      ) : null
    return texts.length > 0 ? [{ path, text: texts.join(' '), hint }] : []
  })
}

function unknownPlanMessage(
  plan: Exclude<DistroWorktreeMovePlan, { outcome: 'checked' | 'not-applicable' }>,
  t: ReturnType<typeof useTranslate>
): string {
  switch (plan.outcome) {
    case 'distro-stopped':
      return t(
        'wslDriveWorktreeMove.card.distroStopped',
        '{{distro}} isn’t running, so Orca can’t check the workspaces this project has in it.',
        { distro: plan.distro }
      )
    case 'distro-unverifiable':
      return t(
        'wslDriveWorktreeMove.card.distroUnknown',
        'Orca can’t tell whether {{distro}} is running, so it didn’t check the workspaces this project has in it.',
        { distro: plan.distro }
      )
    case 'windows-git-missing':
      return wslDriveProjectBlockerMessage({ kind: 'windows-git-missing' }, t)
    case 'windows-git-too-old':
      return t(
        'wslDriveWorktreeMove.card.gitTooOld',
        'This project has workspaces inside its WSL distro. To move them to your Windows drive, Orca needs Git for Windows 2.33 or later, and this computer has {{version}}. Update Git for Windows, then check again.',
        { version: plan.version }
      )
    case 'records-unreadable':
      return t(
        'wslDriveWorktreeMove.card.recordsUnreadable',
        'Orca couldn’t read this repository’s worktree records, so it can’t move anything.'
      )
  }
}
