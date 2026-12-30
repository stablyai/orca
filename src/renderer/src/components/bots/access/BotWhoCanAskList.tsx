import React, { useState } from 'react'
import { Info, Loader2, Plus, TriangleAlert, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { refreshAccessRequests, type HostAccessRequest } from '@/lib/bot-access-requests'
import type { Bot, BotMember } from '../../../../../shared/bot-types'
import type { BotSlackResult } from '../../../../../shared/connector-bot-slack-contract'
import type { BotPeopleFound } from '../../../../../shared/bots/access/bot-people-found'
import { BOT_ACCESS_COPY } from '../../../../../shared/bots/access/bot-access-copy'
import { botSharedApproves } from '../../../../../shared/bots/access/bot-access-grant'
import { BotConnectorSection, BotPeopleChips } from '../connectors/bot-connector-people'
import { BotAccessControlLine, BotAccessDetails } from './BotAccessReach'
import { BotAccessWarningLine } from './BotAccessWarningLine'
import type {
  BotAccessApprovers,
  BotAccessConnector
} from '../../../../../shared/bots/access/bot-access-reach'
import { AttentionDot } from '../needs-you/AttentionDot'
import { BotWhoCanAskPicker } from './BotWhoCanAskPicker'
import { WhoCanAskPeopleRows } from './BotWhoCanAskInsetList'
import { SettingsInsetGroup } from '../settings-view/BotSettingsRows'
import { useBotConnectorPaged } from '@/lib/bots/settings/bot-connector-page'
import { OrcaCloudSignInLine } from '../connectors/orca-cloud-sign-in'
import { accessRequestPerson } from '../../../../../shared/bots/access/bot-access-request'
import { requestLine, useBotWhoCanAsk } from './use-bot-who-can-ask'

/** One connector's people: who is listed, how to find more, and what the card says around them. */
export type BotWhoCanAskService = {
  /** The people this connector lets ask the bot; new ones are saved with `stamp`. */
  listed: (members: readonly BotMember[]) => BotMember[]
  stamp: Pick<BotMember, 'source' | 'workspaceId'>
  /** How many people this connector takes, within the bot's BOT_MAX_MEMBERS overall. */
  max: number
  search: (query: string) => Promise<BotSlackResult<BotPeopleFound>>
  errorMessage: (code: string) => string
  searchPlaceholder: string
  /** The picker's heading over found people, e.g. "People in Globex". */
  peopleHeading: string
  /** Optional heading when the picker also offers Discord roles. */
  rolesHeading?: string
  /** Optional heading when the picker also offers Feishu/Lark groups. */
  groupsHeading?: string
  /** Optional label for the inset list's Add row (defaults to "Add people"). */
  addLabel?: string
  /** Optional live role metadata (color and deleted status) for saved role entries. */
  roleMeta?: (memberId: string) => { color?: number; deleted?: boolean } | null
  /** What an empty search says, naming the query and where it looked. */
  noMatch: (query: string, findsColleagues?: boolean) => { title: string; detail: string }
  /** Where the owner lets a Feishu/Lark app look up the whole company, linked while it may not. */
  findColleaguesUrl?: string
  /** Shown instead of people while the search box is empty, for a service that can't list them. */
  idleHint?: { title: string; detail: string }
  /** The owner's own account here, listed as the owner rather than offered; null when unknown. */
  ownerId: string | null
  /** The owner's other accounts here (GitHub's other linked logins): found as the owner, never offered. */
  otherOwnerIds?: readonly string[]
  /** Its name there, e.g. "@orca-bots"; null when unknown. */
  ownerName: string | null
  /** Its picture there, when the connector sent one. */
  ownerAvatarUrl?: string | null
  kind: BotAccessConnector
  /** Named in the access confirmation, e.g. "Slack" and its workspace. */
  connector: string
  workspace: string | null
  /** What everyone else there gets; null until the bot is reachable there, when `notYet` shows. */
  outsiders: string | null
  notYet: string
  /** Whose Request access this list answers: the connector and workspace the bot is in now. */
  accessRequests?: {
    source: HostAccessRequest['source']
    workspaceId: string
  } | null
}

/** People who pressed Request access, as their connector vouched for them; the owner decides each. */
function AccessRequestRows({
  requests,
  onReview,
  onDecline
}: {
  requests: readonly HostAccessRequest[]
  onReview: (request: HostAccessRequest) => void
  onDecline: (request: HostAccessRequest) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotConnectorSection
      title={t('bots.accessRequest.heading', BOT_ACCESS_COPY.heading)}
      count={requests.length}
    >
      <ul className="mb-4">
        {requests.map((request) => (
          <li key={request.requestId} className="flex h-9 items-center gap-2 text-sm">
            <AttentionDot />
            <span className="min-w-0 flex-1 truncate">
              {accessRequestPerson(request)}
              <span className="ml-1.5 text-xs text-muted-foreground">{requestLine(request)}</span>
            </span>
            <Button size="xs" variant="ghost" onClick={() => onDecline(request)}>
              {t('bots.accessRequest.decline', BOT_ACCESS_COPY.decline)}
            </Button>
            <Button size="xs" onClick={() => onReview(request)}>
              {t('bots.accessRequest.reviewButton', BOT_ACCESS_COPY.review)}
            </Button>
          </li>
        ))}
      </ul>
    </BotConnectorSection>
  )
}

/** A save that failed, with Try again; every view of a Who can ask list says it this way. */
export function BotWhoCanAskSaveFailed({
  message,
  retry,
  className
}: {
  message: string
  retry: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="alert"
      className={cn(
        'flex items-center gap-2 rounded-md border border-destructive/40 px-2.5 py-1.5 text-xs',
        className
      )}
    >
      <TriangleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />
      <span className="min-w-0 flex-1">{message}</span>
      <Button size="xs" variant="outline" onClick={retry}>
        {t('bots.whoCanAsk.retry', 'Try again')}
      </Button>
    </div>
  )
}

/** Who can ask the bot on one connector, as every surface shows it: the requests waiting, one summary,
 *  the people with Add, then advice and what they reach. Adding is always confirmed first. */
export function BotWhoCanAskList({
  bot,
  service,
  compactCaption,
  rows = false
}: {
  bot: Bot
  service: BotWhoCanAskService
  /** A setup dialog's version, under this short label: chips, outsiders behind ⓘ, and one warning
   *  line once someone else is added in place of the summary and what they reach. The caller
   *  translates the label so a trust dialog can keep it from being replaced by a language pack. */
  compactCaption?: string
  /** People as rows instead of chips, on a connector's own page. */
  rows?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const compact = compactCaption !== undefined
  const paged = useBotConnectorPaged()
  const list = useBotWhoCanAsk(bot, service)
  const {
    owner,
    canChange,
    listed,
    scopeNote,
    requests,
    requestsWaitOnSignIn,
    pickerOpen,
    setPickerOpen,
    save,
    saving,
    cap,
    capped,
    keptOnlyMe,
    add,
    review,
    remove,
    keepOnlyMe,
    decline
  } = list
  const others = listed.map((member) => member.name || member.id)
  // An app can't press the button, and a group or role invites nobody by name.
  const people = listed.filter((member) => member.kind === undefined).length
  const approvers: BotAccessApprovers =
    people === listed.length
      ? 'asker'
      : people > 0 || botSharedApproves(bot, service.kind)
        ? 'people-only'
        : 'owner'
  const [confirmOnlyMe, setConfirmOnlyMe] = useState(false)
  const showConfirmOnlyMe = confirmOnlyMe && listed.length > 1
  const requestOnlyMe = (): void => {
    if (listed.length > 1) {
      setConfirmOnlyMe(true)
      return
    }
    setConfirmOnlyMe(false)
    keepOnlyMe()
  }
  const removeOne = (member: BotMember): void => {
    setConfirmOnlyMe(false)
    remove(member)
  }
  const addPeople = canChange ? (
    <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
      <PopoverTrigger asChild>
        <Button
          size={compact ? 'xs' : 'pill'}
          variant={compact ? 'ghost' : 'outline'}
          className={compact ? '-mr-1.5' : undefined}
          aria-label={compact ? t('bots.whoCanAsk.addPeople', 'Add people') : undefined}
          disabled={service.outsiders === null || saving}
        >
          {saving ? <Loader2 className="animate-spin" /> : <Plus />}
          {t('bots.whoCanAsk.add', 'Add')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={compact ? 'end' : 'start'}
        collisionPadding={8}
        wheelScroll
        className="flex w-80 max-w-(--radix-popover-content-available-width) flex-col"
      >
        {pickerOpen ? (
          <BotWhoCanAskPicker bot={bot} service={service} onSave={list.saveTicks} />
        ) : null}
      </PopoverContent>
    </Popover>
  ) : undefined
  return (
    <>
      {requests.length > 0 ? (
        <AccessRequestRows requests={requests} onReview={review} onDecline={decline} />
      ) : null}
      {/* Requests come through Orca Cloud: signed out, nobody's shows, so say why. */}
      {requestsWaitOnSignIn ? (
        <OrcaCloudSignInLine
          className="mb-3"
          text={t('bots.cloudSignIn.accessRequests', 'Access requests need Orca sign-in.')}
          onSignedIn={refreshAccessRequests}
        />
      ) : null}
      {compact ? (
        <div className="flex h-5.5 items-center gap-1">
          <h3 className="text-xs font-medium text-muted-foreground">{compactCaption}</h3>
          {service.outsiders ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={service.outsiders}
                  className="flex size-5 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <Info className="size-3.5" aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-72">
                {service.outsiders}
              </TooltipContent>
            </Tooltip>
          ) : null}
          <span className="ml-auto">{addPeople}</span>
        </div>
      ) : null}
      <BotConnectorSection
        title={
          compact
            ? undefined
            : t('bots.access.whoCanAsk', BOT_ACCESS_COPY.whoCanAsk, { name: bot.name })
        }
        action={
          canChange && !compact && listed.length > 0 && !showConfirmOnlyMe ? (
            <Button
              size="xs"
              variant="ghost"
              className="-mr-2"
              disabled={saving}
              onClick={requestOnlyMe}
            >
              {t('bots.whoCanAsk.onlyMe', 'Only me')}
            </Button>
          ) : undefined
        }
      >
        {compact ? null : (
          <BotAccessControlLine
            bot={bot}
            others={others}
            brief
            outsiders={service.outsiders}
            className="mb-2 text-xs leading-5 text-muted-foreground"
          />
        )}
        {rows ? (
          // On its own page the card is the group, so the rows fill it.
          <SettingsInsetGroup
            className={paged ? '-mx-3 *:rounded-none *:bg-transparent' : undefined}
          >
            <WhoCanAskPeopleRows
              bot={bot}
              service={service}
              list={{ ...list, remove: removeOne }}
            />
          </SettingsInsetGroup>
        ) : (
          <BotPeopleChips
            owner={owner}
            members={listed}
            onRemove={canChange ? removeOne : undefined}
            ownerTag={!compact}
            roleMeta={service.roleMeta}
            add={compact ? undefined : addPeople}
          />
        )}
        {!compact && scopeNote ? (
          <p className="mt-2 text-xs leading-5 text-muted-foreground">{scopeNote}</p>
        ) : null}
        {showConfirmOnlyMe ? (
          <div
            role="alert"
            className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-2.5 py-1.5 text-xs"
          >
            <span>
              {t('bots.whoCanAsk.removeAllPrompt', 'Remove all {{count}}?', {
                count: listed.length
              })}
            </span>
            <span className="inline-flex items-center gap-1">
              <Button
                size="xs"
                variant="destructive"
                disabled={saving}
                onClick={() => {
                  setConfirmOnlyMe(false)
                  keepOnlyMe()
                }}
              >
                {t('bots.whoCanAsk.removeAll', 'Remove all')}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setConfirmOnlyMe(false)}>
                {t('common.cancel', 'Cancel')}
              </Button>
            </span>
          </div>
        ) : null}
        {keptOnlyMe && listed.length === 0 && !saving ? (
          <div role="status" className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1">
              {t('bots.whoCanAsk.keptOnlyMe', 'Removed {{names}}.', {
                names: keptOnlyMe.map((member) => member.name || member.id).join(', ')
              })}
            </span>
            {/* Giving them access back is a grant, so it asks first like any add. */}
            <Button size="xs" variant="ghost" onClick={() => void add(keptOnlyMe)}>
              <Undo2 />
              {t('bots.access.undo', BOT_ACCESS_COPY.undo)}
            </Button>
          </div>
        ) : null}
        {saving ? (
          <p role="status" className="mt-2 text-xs text-muted-foreground">
            {t('bots.whoCanAsk.saving', 'Saving…')}
          </p>
        ) : save.kind === 'failed' ? (
          <BotWhoCanAskSaveFailed className="mt-2" message={save.message} retry={save.retry} />
        ) : capped && listed.length > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t('bots.whoCanAsk.cap', '{{count}} people is the most here.', { count: cap })}
          </p>
        ) : null}
        {compact && listed.length > 0 ? <BotAccessWarningLine bot={bot} others={others} /> : null}
      </BotConnectorSection>
      {/* Only you can ask: nothing shows, so its access isn't read. */}
      {!compact && listed.length > 0 ? (
        <BotAccessDetails
          bot={bot}
          others={listed.length}
          connector={service.kind}
          approvers={approvers}
        />
      ) : null}
      {canChange ? <NotYetReachable service={service} compact={compact} /> : null}
    </>
  )
}

/** Why nobody can be added yet, until the bot is reachable there. */
function NotYetReachable({
  service,
  compact
}: {
  service: BotWhoCanAskService
  compact: boolean
}): React.JSX.Element | null {
  return service.outsiders ? null : (
    <p className={cn('text-xs text-muted-foreground', compact ? 'mt-2' : 'mt-2.5')}>
      {service.notYet}
    </p>
  )
}
