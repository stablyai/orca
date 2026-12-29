// Who can ask, as one list of real people: requests waiting first (their actions under the full
// name), the owner, the people added (✕ on hover), and Add people last.
import React from 'react'
import { Loader2, Plus, TriangleAlert, X } from 'lucide-react'
import { ConnectorAvatar } from '@/components/ConnectorAvatar'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { botMemberSource, type Bot, type BotMember } from '../../../../../shared/bot-types'
import { BOT_ACCESS_COPY } from '../../../../../shared/bots/access/bot-access-copy'
import { accessRequestPerson } from '../../../../../shared/bots/access/bot-access-request'
import { AttentionDot } from '../needs-you/AttentionDot'
import {
  BotConnectorCaption,
  BotMemberAvatar,
  BotOwnerAvatar
} from '../connectors/bot-connector-people'
import { BotAccessControlLine } from './BotAccessReach'
import type { BotWhoCanAskService } from './BotWhoCanAskList'
import { requestLine, useBotWhoCanAsk } from './use-bot-who-can-ask'
import { BotWhoCanAskPicker } from './BotWhoCanAskPicker'
import { OrcaCloudSignInLine } from '../connectors/orca-cloud-sign-in'
import { refreshAccessRequests } from '@/lib/bot-access-requests'
import { SettingsInsetGroup } from '../settings-view/BotSettingsRows'
import { useBotConnectorPaged } from '@/lib/bots/settings/bot-connector-page'

const ROW = 'flex min-h-11 w-full min-w-0 items-center gap-2.5 px-3 py-2 text-[13px]'

const memberName = (member: BotMember): string => member.name || member.id

export function BotWhoCanAskInsetList({
  bot,
  service,
  ownerRows
}: {
  bot: Bot
  service: BotWhoCanAskService
  /** Rows of its own for the owner; the texts around the card then line up with those inside it. */
  ownerRows?: (owner: string) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const list = useBotWhoCanAsk(bot, service)
  const { listed, scopeNote, requests, saving, save, capped, cap } = list
  const addDisabled = service.outsiders === null || capped || saving
  const roleInfo = (member: BotMember) =>
    member.kind === 'role' ? service.roleMeta?.(member.id) : undefined
  const noteClass = cn('mt-2 text-xs leading-5 text-muted-foreground', ownerRows && 'px-3')
  return (
    <AskSection aligned={ownerRows !== undefined}>
      {list.requestsWaitOnSignIn ? (
        <OrcaCloudSignInLine
          className="mb-2"
          text={t('bots.cloudSignIn.accessRequests', 'Access requests need Orca sign-in.')}
          onSignedIn={refreshAccessRequests}
        />
      ) : null}
      <AskRows aligned={ownerRows !== undefined}>
        {ownerRows ? ownerRows(list.owner) : <WhoCanAskOwnerRow owner={list.owner} />}
        {requests.map((request) => {
          const { id, avatarUrl } = request.requester
          const person = accessRequestPerson(request)
          return (
            <div key={request.requestId} data-inset-row="" className={cn(ROW, 'items-start')}>
              <AttentionDot />
              <span className="mt-px size-5.5 shrink-0">
                <BotMemberAvatar
                  member={{ id, name: person, ...(avatarUrl ? { avatarUrl } : {}) }}
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium leading-[18px] break-words">{person}</span>
                <span className="block text-xs leading-4 break-words text-muted-foreground">
                  {requestLine(request)}
                </span>
                <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Button size="xs" variant="outline" onClick={() => list.review(request)}>
                    {t('bots.accessRequest.reviewButton', BOT_ACCESS_COPY.review)}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => list.decline(request)}>
                    {t('bots.accessRequest.decline', BOT_ACCESS_COPY.decline)}
                  </Button>
                </span>
              </span>
            </div>
          )
        })}
        {listed.map((member) => {
          const isDeletedRole = member.kind === 'role' && roleInfo(member)?.deleted === true
          const tag =
            member.kind === 'role'
              ? isDeletedRole
                ? t('bots.discord.whoCanAsk.deletedRole', 'Deleted role')
                : t('bots.discord.whoCanAsk.roleTag', 'Discord role')
              : member.kind === 'group'
                ? t('bots.lark.whoCanAsk.groupTag', 'Group')
                : null
          const removeLabel = t('bots.whoCanAsk.removePerson', 'Remove {{name}}', {
            name: memberName(member)
          })
          return (
            <div
              key={`${botMemberSource(member)}:${member.id}`}
              data-inset-row=""
              className={cn(ROW, 'group/person')}
            >
              <span className="size-5.5 shrink-0">
                <BotMemberAvatar
                  member={member}
                  roleColor={roleInfo(member)?.color}
                  muted={isDeletedRole}
                />
              </span>
              <span
                className={cn(
                  'min-w-0 flex-1 font-medium',
                  member.source === 'lark' ? 'break-words' : 'truncate',
                  isDeletedRole && 'text-muted-foreground line-through'
                )}
              >
                {memberName(member)}
              </span>
              {!list.canChange ? (
                tag && <span className="text-xs text-muted-foreground">{tag}</span>
              ) : isDeletedRole ? (
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">{tag}</span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    className="-mr-1.5"
                    aria-label={removeLabel}
                    onClick={() => list.remove(member)}
                  >
                    <X />
                  </Button>
                </span>
              ) : tag ? (
                <span className="relative flex shrink-0 items-center justify-end">
                  <span className="text-xs text-muted-foreground transition-opacity group-hover/person:opacity-0 group-focus-within/person:opacity-0">
                    {tag}
                  </span>
                  <span className="absolute top-1/2 -right-1.5 -translate-y-1/2 opacity-0 transition-opacity group-hover/person:opacity-100 focus-within:opacity-100">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={removeLabel}
                      onClick={() => list.remove(member)}
                    >
                      <X />
                    </Button>
                  </span>
                </span>
              ) : (
                <span className="-mr-1.5 shrink-0 opacity-0 transition-opacity group-hover/person:opacity-100 focus-within:opacity-100">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={removeLabel}
                    onClick={() => list.remove(member)}
                  >
                    <X />
                  </Button>
                </span>
              )}
            </div>
          )
        })}
        {list.canChange ? (
          <Popover open={list.pickerOpen} onOpenChange={list.setPickerOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-inset-row=""
                disabled={addDisabled}
                title={
                  capped
                    ? t('bots.whoCanAsk.cap', '{{count}} people is the most here.', { count: cap })
                    : undefined
                }
                className={cn(
                  ROW,
                  'text-left text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:bg-accent/60 disabled:pointer-events-none disabled:opacity-50'
                )}
              >
                <span className="flex size-5.5 shrink-0 items-center justify-center rounded-full border border-dashed border-muted-foreground/50">
                  {saving ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Plus className="size-3" />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">
                  {service.addLabel ?? t('bots.whoCanAsk.addPeople', 'Add people')}
                </span>
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              collisionPadding={8}
              wheelScroll
              className="flex w-80 max-w-(--radix-popover-content-available-width) flex-col"
            >
              {list.pickerOpen ? (
                <BotWhoCanAskPicker
                  bot={bot}
                  service={service}
                  owner={list.owner}
                  onPicked={(picked) => void list.add(picked)}
                />
              ) : null}
            </PopoverContent>
          </Popover>
        ) : null}
      </AskRows>
      {scopeNote ? (
        <p className={noteClass}>{scopeNote}</p>
      ) : (
        <BotAccessControlLine bot={bot} others={listed.map(memberName)} className={noteClass} />
      )}
      {save.kind === 'failed' ? (
        <div
          role="alert"
          className="mt-2 flex items-center gap-2 rounded-md border border-destructive/40 px-2.5 py-1.5 text-xs"
        >
          <TriangleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />
          <span className="min-w-0 flex-1">{save.message}</span>
          <Button size="xs" variant="outline" onClick={save.retry}>
            {t('bots.whoCanAsk.retry', 'Try again')}
          </Button>
        </div>
      ) : null}
    </AskSection>
  )
}

function AskSection({ children, aligned }: { children: React.ReactNode; aligned?: boolean }) {
  const t = useTranslate()
  // On the connector's own page the list is one of its cards.
  const paged = useBotConnectorPaged()
  const title = t('bots.whoCanAsk.caption', 'Who can ask')
  return (
    <div className={paged ? (aligned ? 'mt-5' : 'mt-3.5') : undefined}>
      {aligned ? (
        <h3 className="mb-2 px-3 text-xs leading-4 font-medium text-muted-foreground">{title}</h3>
      ) : (
        <BotConnectorCaption title={title} />
      )}
      {children}
    </div>
  )
}

function AskRows({ children, aligned }: { children: React.ReactNode; aligned?: boolean }) {
  const paged = useBotConnectorPaged()
  return (
    <SettingsInsetGroup
      className={cn(
        paged && '*:border *:border-border *:bg-card',
        aligned && '[&_[data-inset-row]+[data-inset-row]]:before:left-11!'
      )}
    >
      {children}
    </SettingsInsetGroup>
  )
}

export function WhoCanAskOwnerRow({
  owner,
  picture,
  note
}: {
  owner: string
  /** Their account here, drawn in place of the person icon. */
  picture?: { url: string | null | undefined }
  note?: string
}) {
  const t = useTranslate()
  return (
    <div data-inset-row="" className={ROW}>
      <span className="size-5.5 shrink-0">
        {picture ? (
          <ConnectorAvatar avatarUrl={picture.url} name={owner} className="size-full" />
        ) : (
          <BotOwnerAvatar />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{owner}</span>
        {note ? <span className="block text-xs text-muted-foreground">{note}</span> : null}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {t('bots.whoCanAsk.owner', 'Owner')}
      </span>
    </div>
  )
}

export function WhoCanAskInset({ owner }: { owner: string }) {
  return (
    <AskSection>
      <AskRows>
        <WhoCanAskOwnerRow owner={owner} />
      </AskRows>
    </AskSection>
  )
}
