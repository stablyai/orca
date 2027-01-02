import React, { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostLabels } from '../hosts/use-bot-host-label'
import { SettingsSubsectionHeader } from '@/components/settings/form-controls/SettingsFormControls'
import {
  SETTINGS_GROUP_BLOCK_CLASS,
  SettingsGroupInsetList
} from '@/components/settings/section-layout/SettingsGroup'
import { useBots, useHostBots } from '@/lib/bot-catalog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { slackGrantCalls } from '@/lib/slack-grant-calls'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  slackTeamState,
  useBotSlack,
  useBotSlackSnapshot,
  type BotSlackView
} from '@/lib/bots/connectors/bot-slack-state'
import { botSlackApps, type Bot } from '#shared/bot-types'
import { botSlackErrorMessage } from './bot-slack-copy'
import { SlackConfigTokenForm } from './SlackConfigTokenForm'

/** The Slack workspaces one computer's bots are in, each with the bots it holds. */
export function slackWorkspaces(bots: readonly Bot[]): { teamId: string; bots: Bot[] }[] {
  const byTeam = new Map<string, Bot[]>()
  for (const bot of bots) {
    for (const { teamId } of botSlackApps(bot)) {
      byTeam.set(teamId, [...(byTeam.get(teamId) ?? []), bot])
    }
  }
  return [...byTeam].map(([teamId, teamBots]) => ({ teamId, bots: teamBots }))
}

/** The workspace as one of its bots' Slack state reports it: its name, and who installed that bot. */
function useSlackTeam(
  bot: Bot | undefined,
  teamId: string
): { name: string; installerName: string | null } {
  return slackTeamIn(useBotSlack(bot ?? null), teamId)
}

function slackTeamIn(
  view: BotSlackView,
  teamId: string
): { name: string; installerName: string | null } {
  const team = view.status === 'ready' ? slackTeamState(view.slack, teamId) : null
  return team?.state === 'installed'
    ? { name: team.teamName ?? teamId, installerName: team.installerName ?? null }
    : { name: teamId, installerName: null }
}

// One bot per workspace, built once per host bot list however many names read it.
const firstBotByTeam = new WeakMap<readonly Bot[], Map<string, Bot>>()
function firstBotInTeam(bots: readonly Bot[], teamId: string): Bot | undefined {
  let byTeam = firstBotByTeam.get(bots)
  if (!byTeam) {
    byTeam = new Map()
    for (const bot of bots) {
      for (const app of botSlackApps(bot)) {
        if (!byTeam.has(app.teamId)) {
          byTeam.set(app.teamId, bot)
        }
      }
    }
    firstBotByTeam.set(bots, byTeam)
  }
  return byTeam.get(teamId)
}

/** The workspace's name as one of the host's bots' Slack state reports it; its id until then, or if none. */
export function SlackTeamName({
  hostId,
  teamId
}: {
  hostId: ExecutionHostId
  teamId: string
}): React.JSX.Element {
  return <>{useSlackTeamName(hostId, teamId)}</>
}

/** The workspace's name as one of the host's bots there reads it; its id until known. */
export function useSlackTeamName(hostId: ExecutionHostId, teamId: string): string {
  // A name only: never follows that bot's own pending install.
  const bot = firstBotInTeam(useHostBots(hostId), teamId)
  return slackTeamIn(useBotSlackSnapshot(bot ?? null), teamId).name
}

function SlackTeamLabel({
  bot,
  teamId
}: {
  bot: Bot | undefined
  teamId: string
}): React.JSX.Element {
  return <>{useSlackTeam(bot, teamId).name}</>
}

/** One bot in its workspace, and who installed it there, so a wrong Slack user shows. */
function SlackBotInstaller({ bot, teamId }: { bot: Bot; teamId: string }): React.JSX.Element {
  const t = useTranslate()
  const { installerName } = useSlackTeam(bot, teamId)
  return (
    <>
      {installerName
        ? t('bots.slack.workspaces.installedBy', '{{bot}}, installed by @{{user}}', {
            bot: bot.name,
            user: installerName
          })
        : bot.name}
    </>
  )
}

/** "CoS, installed by @x · Docs bot, installed by @y": each bot's own installer, its Slack owner. */
function SlackTeamDetail({ bots, teamId }: { bots: Bot[]; teamId: string }): React.JSX.Element {
  return (
    <>
      {bots.map((bot, index) => (
        <React.Fragment key={bot.id}>
          {index > 0 ? ' · ' : null}
          <SlackBotInstaller bot={bot} teamId={teamId} />
        </React.Fragment>
      ))}
    </>
  )
}

function ReconnectForm({
  hostIds,
  teamId,
  onReconnected,
  onUnsavedChange
}: {
  hostIds: readonly ExecutionHostId[]
  teamId: string | null
  onReconnected: () => void
  onUnsavedChange: (unsaved: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hostNames = useBotHostLabels(hostIds)
  const mountedRef = useMountedRef()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (refreshToken: string): Promise<void> => {
    setBusy(true)
    setError(null)
    const { hostId, result: grant } = await slackGrantCalls(hostIds).save({ refreshToken })
    setBusy(false)
    if (!grant.ok) {
      setError(botSlackErrorMessage(grant, hostNames.get(hostId) ?? null))
      return
    }
    if (grant.value.teamId !== teamId) {
      setError(
        t(
          'bots.slack.workspaces.otherTeam',
          'That token is for another workspace. Orca keeps it for that workspace.'
        )
      )
      return
    }
    toast.success(t('bots.slack.workspaces.reconnected', 'Slack workspace reconnected.'))
    // Closed meanwhile: the dialog may already show another workspace.
    if (mountedRef.current) {
      onReconnected()
    }
  }

  return (
    <SlackConfigTokenForm
      submitLabel={t('bots.slack.workspaces.reconnect', 'Reconnect')}
      busy={busy}
      error={error}
      onSubmit={(token) => void submit(token)}
      onUnsavedChange={onUnsavedChange}
    />
  )
}

function ReconnectDialog({
  hostIds,
  teamId,
  onOpenChange
}: {
  hostIds: readonly ExecutionHostId[]
  teamId: string | null
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [unsaved, setUnsaved] = useState(false)
  return (
    <Dialog open={teamId !== null} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-lg"
        onInteractOutside={preventOutsideDismissWhenDirty(() => unsaved)}
      >
        <DialogHeader>
          <DialogTitle>
            {t('bots.slack.workspaces.reconnectTitle', 'Reconnect Slack workspace')}
          </DialogTitle>
          <DialogDescription>
            {t('bots.slack.workspaces.reconnectFor', 'Workspace {{teamId}}', { teamId })}
          </DialogDescription>
        </DialogHeader>
        <ReconnectForm
          key={teamId}
          hostIds={hostIds}
          teamId={teamId}
          onReconnected={() => onOpenChange(false)}
          onUnsavedChange={setUnsaved}
        />
      </DialogContent>
    </Dialog>
  )
}

/**
 * Settings › Bots › Slack workspaces: the host account's grant per workspace, renewed or forgotten
 * here. `account` names the Orca account the grants belong to; `hostIds` are every computer on it,
 * whose bots share its grants and any of which can answer for it.
 */
export function SlackWorkspacesSettings({
  hostIds,
  account
}: {
  hostIds: readonly ExecutionHostId[]
  account: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostNames = useBotHostLabels(hostIds)
  const workspaces = slackWorkspaces(useBots().filter((bot) => hostIds.includes(bot.hostId)))
  const [reconnecting, setReconnecting] = useState<string | null>(null)

  const forget = async (teamId: string): Promise<void> => {
    const { hostId, result } = await slackGrantCalls(hostIds).forget({ teamId })
    if (!result.ok) {
      toast.error(botSlackErrorMessage(result, hostNames.get(hostId) ?? null))
      return
    }
    toast.success(
      t(
        'bots.slack.workspaces.forgotten',
        'Forgotten. Bots already there stay in Slack; new bots there need a new token.'
      )
    )
  }

  // The Connectors list already says when there are none.
  if (workspaces.length === 0) {
    return null
  }
  const title = t('bots.slack.workspaces.title', 'Slack workspaces')
  return (
    <section className={SETTINGS_GROUP_BLOCK_CLASS}>
      <SettingsSubsectionHeader
        title={title}
        description={
          account
            ? t(
                'bots.slack.workspaces.descriptionFor',
                'Orca Cloud keeps one encrypted token per workspace for {{account}}. The Slack user who connected it owns the bots it installs.',
                { account }
              )
            : t(
                'bots.slack.workspaces.description',
                'For Slack, Orca Cloud keeps one encrypted token per workspace to create each bot’s app.'
              )
        }
      />
      <SettingsGroupInsetList rowCount={workspaces.length} label={title}>
        {workspaces.map(({ teamId, bots: teamBots }) => (
          <div key={teamId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
            <div className="min-w-0 grow basis-40">
              <p className="truncate text-sm font-medium">
                <SlackTeamLabel bot={teamBots[0]} teamId={teamId} />
              </p>
              <p className="truncate text-xs text-muted-foreground">
                <SlackTeamDetail bots={teamBots} teamId={teamId} />
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setReconnecting(teamId)}>
              {t('bots.slack.workspaces.reconnect', 'Reconnect')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void forget(teamId)}>
              {t('bots.slack.workspaces.forget', 'Forget')}
            </Button>
          </div>
        ))}
      </SettingsGroupInsetList>
      <ReconnectDialog
        hostIds={hostIds}
        teamId={reconnecting}
        onOpenChange={(open) => {
          if (!open) {
            setReconnecting(null)
          }
        }}
      />
    </section>
  )
}
