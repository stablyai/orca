// Share bot's contents and its last row: one row per part with a quiet value, then the one next
// step (Publish link, Update link or Sign in to publish). The desktop's BotShareOverview and footer.
import type { ReactNode } from 'react'
import {
  BookOpen,
  Brain,
  Check,
  Clock,
  Minus,
  NotebookPen,
  RefreshCw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Smile,
  TriangleAlert,
  Wrench
} from 'lucide-react-native'
import { allMemory, pickedOf } from '../../../../src/shared/bots/bot-share-pick-lists'
import {
  pickedSkillNames,
  unpackableSkills
} from '../../../../src/shared/bots/bot-share-skill-picks'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Button } from '../../ui/components/Button'
import { ListRow, type ListRowLeading } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Spinner } from '../../ui/components/Progress'
import { Switch } from '../../ui/components/Switch'
import { Text } from '../../ui/components/Text'
import { Icon, type UiIcon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { MobileBotTextButton } from '../MobileBotTextButton'
import { botShareCheckSummary, botShareLines } from './bot-share-copy'
import type { useHostOrcaSignIn } from './use-host-orca-sign-in'
import type { PhoneShareLinkState } from './use-phone-bot-share-link'
import { uniqueEvents, type ShareContext, type ShareList } from './mobile-share-pages'

export type Phase = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done'; updated: boolean }
/** "2 of 3", or every name when all are picked. */
function partValue(
  picked: readonly string[],
  all: number,
  t: ReturnType<typeof useMobileTranslation>
) {
  return picked.length === all && all > 0
    ? picked.join(', ')
    : t('bots.share.countOf', '{{picked}} of {{all}}', { picked: picked.length, all })
}

function firstWords(note: string): string | null {
  const words = note.trim().split(/\s+/).filter(Boolean)
  return words.length === 0 ? null : `${words.slice(0, 5).join(' ')}${words.length > 5 ? '…' : ''}`
}

/** One part: icon, title, a quiet value; "None" when empty and nothing to open. */
function PartRow(props: {
  leading: ListRowLeading
  title: string
  value?: string
  tone?: 'secret' | 'warning'
  empty?: boolean
  accessory?: ReactNode
  onOpen?: () => void
}) {
  const t = useMobileTranslation()
  const { onOpen } = props
  const opens = Boolean(onOpen) && !props.empty
  const value = props.empty ? t('bots.share.none', 'None') : props.value
  return (
    <ListRow
      leading={props.leading}
      title={props.title}
      value={props.tone ? undefined : value}
      trailing={
        <>
          {props.tone && value ? (
            <Text
              variant="body"
              tone={props.tone === 'secret' ? 'danger' : 'warning'}
              numberOfLines={1}
              className="max-w-[60%] shrink"
            >
              {value}
            </Text>
          ) : null}
          {props.accessory}
        </>
      }
      navigates={opens && !props.accessory}
      onPress={opens && onOpen ? () => onOpen() : undefined}
    />
  )
}

function partIcon(icon: UiIcon): ListRowLeading {
  return { kind: 'icon', icon }
}

/** A coloured 20 icon in the 24 slot; the whole group takes it, so the rows' text lines up. */
function statusIcon(icon: UiIcon, color: string): ListRowLeading {
  return { kind: 'custom', node: <Icon icon={icon} size={20} color={color} />, width: 24 }
}

/** The candidate's parts, or the same rows waiting on it. */
export function ShareOverview(props: {
  ctx: ShareContext | null
  online: boolean
  /** Over the parts, e.g. Next update. */
  header?: string
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const { ctx } = props
  if (!ctx) {
    return (
      <ListSection header={props.header} className="-mx-4">
        <ListRow leading={partIcon(Smile)} title={t('bots.share.soul', 'Soul')} />
        <ListRow leading={partIcon(BookOpen)} title={t('bots.share.skills', 'Skills')} />
        <ListRow leading={partIcon(Clock)} title={t('bots.share.automations', 'Automations')} />
        <ListRow leading={partIcon(Wrench)} title={t('bots.share.tools', 'Tools')} />
        <ListRow
          leading={partIcon(Brain)}
          title={t('bots.share.includeMemory', 'Include memory')}
          trailing={<Spinner />}
        />
      </ListSection>
    )
  }
  const { candidate, selection, spots } = ctx
  const { available, leftOut } = candidate
  const list = (name: ShareList) => () => ctx.open({ kind: 'list', list: name })
  const skills = pickedSkillNames(selection.skills, available.skills, selection.outsideSkills)
  const skillsLeftOut = unpackableSkills(leftOut).length
  const events = uniqueEvents(available.eventSuggestions)
  const automationNames = [
    ...available.schedules
      .filter((s) => pickedOf(selection.schedules, [s.automationId]).length > 0)
      .map((s) => s.name),
    ...events
      .filter((e) => pickedOf(selection.eventSuggestions, [e.automationId]).length > 0)
      .map((e) => e.name)
  ]
  const webhooks = leftOut.filter((entry) => entry.kind === 'automation').length
  const automations = available.schedules.length + events.length
  const tools = pickedOf(
    selection.tools,
    available.tools.map((tool) => tool.name)
  )
  const commands = leftOut.filter(
    (entry) => entry.kind === 'tool' && entry.why === 'command'
  ).length
  const memoryOn = selection.memory !== undefined
  const memorySecret = spots.some(
    (spot) => spot.flag.kind === 'secret' && spot.part?.startsWith('memory:')
  )
  const secrets = spots.filter((spot) => spot.flag.kind === 'secret').length
  const lines = botShareLines(available.soulLines, t)
  const CheckIcon = secrets > 0 ? ShieldAlert : spots.length > 0 ? TriangleAlert : ShieldCheck
  return (
    <>
      <ListSection header={props.header} className="-mx-4">
        <PartRow
          leading={partIcon(Smile)}
          title={t('bots.share.soul', 'Soul')}
          value={lines}
          onOpen={() =>
            ctx.open({
              kind: 'part',
              part: 'soul',
              title: t('bots.share.soul', 'Soul'),
              detail: `SOUL.md · ${lines}`
            })
          }
        />
        <PartRow
          leading={partIcon(BookOpen)}
          title={t('bots.share.skills', 'Skills')}
          // Opens to show skills that can't be shared, but only shareable ones count.
          empty={available.skills.length + skillsLeftOut === 0}
          value={
            available.skills.length === 0
              ? t('bots.share.none', 'None')
              : partValue(skills, available.skills.length, t)
          }
          onOpen={list('skills')}
        />
        <PartRow
          leading={partIcon(Clock)}
          title={t('bots.share.automations', 'Automations')}
          empty={automations + webhooks === 0}
          value={partValue(automationNames, automations + webhooks, t)}
          onOpen={list('automations')}
        />
        <PartRow
          leading={partIcon(Wrench)}
          title={t('bots.share.tools', 'Tools')}
          empty={available.tools.length + commands === 0}
          value={partValue(tools, available.tools.length + commands, t)}
          onOpen={list('tools')}
        />
        <PartRow
          leading={partIcon(Brain)}
          title={t('bots.share.includeMemory', 'Include memory')}
          tone={memorySecret ? 'secret' : undefined}
          value={
            memoryOn
              ? t('bots.share.countOf', '{{picked}} of {{all}}', {
                  picked: selection.memory?.length ?? 0,
                  all: available.memory.length
                })
              : undefined
          }
          accessory={
            <Switch
              value={memoryOn}
              disabled={available.memory.length === 0 || !props.online}
              accessibilityLabel={t('bots.share.includeMemory', 'Include memory')}
              onValueChange={(on) => {
                // On sends every file; the list that opens is for leaving some out.
                ctx.select({ memory: on ? allMemory(available.memory) : undefined })
                if (on) {
                  ctx.open({ kind: 'list', list: 'memory' })
                }
              }}
            />
          }
          onOpen={memoryOn ? list('memory') : undefined}
        />
        {candidate.notIncluded.length > 0 ? (
          <PartRow
            leading={partIcon(Minus)}
            title={t('bots.share.notIncluded', 'Not included')}
            value={String(candidate.notIncluded.length)}
            onOpen={list('notIncluded')}
          />
        ) : null}
      </ListSection>
      <ListSection className="-mx-4">
        <PartRow
          leading={statusIcon(NotebookPen, colors.mutedForeground)}
          title={t('bots.share.setupNote', 'Setup note')}
          value={firstWords(ctx.note) ?? t('bots.share.add', 'Add')}
          onOpen={list('note')}
        />
        <PartRow
          leading={statusIcon(
            CheckIcon,
            secrets > 0
              ? colors.dangerText
              : spots.length > 0
                ? colors.warningText
                : colors.successText
          )}
          title={t('bots.share.safetyCheck', 'Safety check')}
          tone={secrets > 0 ? 'secret' : spots.length > 0 ? 'warning' : undefined}
          value={botShareCheckSummary(spots, t)}
          onOpen={spots.length > 0 ? list('check') : undefined}
        />
      </ListSection>
    </>
  )
}

/** The flow's last row: the one next step, with the line that says why it waits. */
export function ShareFoot(props: {
  read: PhoneShareLinkState['read']
  link: { url: string } | null
  phase: Phase
  error: { message: string; moved: boolean } | null
  secret: boolean
  upToDate: boolean | null
  ready: boolean
  building: boolean
  signIn: ReturnType<typeof useHostOrcaSignIn>
  hostName: string
  onPublish: () => void
  onReload: () => void
  onDone: () => void
}) {
  const t = useMobileTranslation()
  const { phase, link, signIn } = props
  const busy = phase.kind === 'busy'
  if (phase.kind === 'done') {
    return (
      <View className={FOOT}>
        <Button label={t('bots.share.done', 'Done')} size="lg" onPress={() => props.onDone()} />
      </View>
    )
  }
  if (props.read.kind === 'signIn') {
    const waiting = signIn.view.phase === 'waiting'
    return (
      <View className={FOOT}>
        {waiting ? (
          <ListSection className="-mx-4">
            <ListRow
              leading={{ kind: 'custom', node: <Spinner />, width: 24 }}
              title={t('bots.share.waitingSignIn', 'Waiting for sign-in in your browser')}
              subtitle={t('bots.share.signInFor', 'Signs {{host}} in to Orca.', {
                host: props.hostName
              })}
              subtitleLines={2}
              trailing={
                <MobileBotTextButton
                  label={t('bots.share.cancelSignIn', 'Cancel sign-in')}
                  onPress={() => signIn.cancel()}
                />
              }
            />
          </ListSection>
        ) : (
          <Text
            variant="footnote"
            tone={signIn.view.phase === 'failed' ? 'danger' : 'muted'}
            className="text-center"
          >
            {signIn.view.phase === 'failed'
              ? signIn.view.error || t('bots.share.signIn', 'Sign in to Orca to share.')
              : t('bots.share.signIn', 'Sign in to Orca to share.')}
          </Text>
        )}
        {waiting ? null : (
          <Button
            label={t('bots.share.signInToPublish', 'Sign in to publish')}
            size="lg"
            icon={Share2}
            onPress={() => signIn.start()}
          />
        )}
      </View>
    )
  }
  const message = props.secret
    ? { text: t('bots.share.removeSecret', 'Remove the secret to publish'), error: true }
    : props.error
      ? { text: props.error.message, error: true }
      : link || props.read.kind === 'loading'
        ? null
        : {
            text: t('bots.share.description', 'Anyone with the link can make a copy.'),
            error: false
          }
  const primary = link ? (
    props.error?.moved ? (
      <Button
        label={t('bots.share.reload', 'Reload')}
        size="lg"
        icon={RefreshCw}
        onPress={() => props.onReload()}
      />
    ) : (
      <Button
        label={
          props.upToDate
            ? t('bots.share.upToDate', 'Up to date')
            : t('bots.share.updateLink', 'Update link')
        }
        size="lg"
        icon={props.upToDate ? Check : RefreshCw}
        disabled={!props.ready || props.upToDate === true}
        loading={busy || (props.building && !props.upToDate)}
        onPress={() => props.onPublish()}
      />
    )
  ) : (
    <Button
      label={t('bots.share.publishLink', 'Publish link')}
      size="lg"
      icon={Share2}
      disabled={!props.ready}
      loading={busy || props.read.kind === 'loading'}
      onPress={() => props.onPublish()}
    />
  )
  return (
    <View className={FOOT}>
      {message ? (
        <Text variant="footnote" tone={message.error ? 'danger' : 'muted'} className="text-center">
          {message.text}
        </Text>
      ) : null}
      {primary}
    </View>
  )
}

const FOOT = 'gap-2 pt-4 pb-3'
