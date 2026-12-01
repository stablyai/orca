import { useMemo, useState } from 'react'
import { Bot, CheckCircle2, ChevronRight, MessagesSquare, Search, UsersRound } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import {
  botGroupTemplate,
  BOT_GROUP_TEMPLATES,
  BOT_GROUP_TEAM_CATEGORIES
} from '../../../../../shared/bots/bot-group-templates'
import type {
  BotGroupTeam,
  BotGroupTeamCreateParams
} from '../../../../../shared/bots/bot-group-team-schema'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { ownBotHost } from '@/lib/bot-hosts'
import { refreshBotGroupTeams, useBotGroupTeams } from '@/lib/bot-team-catalog'
import { createBotGroupTeam, retryBotGroupTeam } from '@/lib/bot-team-rpc'
import { botErrorText } from '../bot-presentation'
import { BotTemplateMascot } from './BotTemplateMascot'
import { BotTeamProgress } from './BotTeamProgress'
import { BotTeamTemplateDetail } from './BotTeamTemplateDetail'
import { useBotTeamDelete } from './use-bot-team-delete'
import {
  botTeamCategoryLabel,
  botTeamMemberName,
  botTeamMemberSource,
  botTeamRoomName,
  botTeamTemplateLine,
  botTeamTemplateMatches,
  botTeamTemplateName
} from './bot-team-words'

const CATEGORY_ICONS = {
  product: Bot,
  release: MessagesSquare,
  support: UsersRound,
  personal: CheckCircle2
}

function TeamStatusBadge({ team }: { team: BotGroupTeam }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Badge variant={team.status === 'failed' ? 'destructive' : 'referenceLabel'}>
      {t(`bots.teams.status.${team.status}`, team.status)}
    </Badge>
  )
}

export function BotTeamsPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  const teams = useBotGroupTeams()
  const removeTeam = useBotTeamDelete()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<(typeof BOT_GROUP_TEAM_CATEGORIES)[number] | null>(null)
  const [selectedTemplateId, setSelectedTemplateId] = useState(BOT_GROUP_TEMPLATES[0]?.id ?? null)
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null)
  const [teamName, setTeamName] = useState('')
  const [disabledMembers, setDisabledMembers] = useState<ReadonlySet<string>>(new Set())
  const [creatingRequestId, setCreatingRequestId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const shown = useMemo(
    () =>
      BOT_GROUP_TEMPLATES.filter(
        (template) =>
          (!category || template.category === category) &&
          botTeamTemplateMatches(template, query, t)
      ),
    [category, query, t]
  )
  const selectedTemplate =
    shown.find((template) => template.id === selectedTemplateId) ??
    botGroupTemplate(selectedTemplateId ?? '') ??
    shown[0] ??
    null
  const selectedTeam = teams.find((team) => team.id === selectedTeamId) ?? null
  const creatingTeam = teams.find((team) => team.requestId === creatingRequestId) ?? null
  const shownTeam = creatingTeam ?? selectedTeam
  const suggestedName = selectedTemplate ? botTeamTemplateName(selectedTemplate, t) : ''
  const resolvedTeamName = teamName.trim() || suggestedName
  const chooseTemplate = (templateId: string): void => {
    setSelectedTemplateId(templateId)
    setSelectedTeamId(null)
    setTeamName('')
    setDisabledMembers(new Set())
    setError(null)
  }

  const chooseTeam = (team: BotGroupTeam): void => {
    setSelectedTeamId(team.id)
    setError(null)
  }

  const refreshLocalCatalog = async (): Promise<void> => {
    await Promise.all([
      refreshBotHost(ownBotHost().hostId),
      refreshBotHostGroups(ownBotHost().hostId),
      refreshBotGroupTeams()
    ])
  }

  const create = async (): Promise<void> => {
    if (!selectedTemplate || !resolvedTeamName) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const clientRequestId = createNonSecureContextUuid()
      setCreatingRequestId(clientRequestId)
      const params: BotGroupTeamCreateParams = {
        templateId: selectedTemplate.id,
        templateVersion: selectedTemplate.version,
        name: resolvedTeamName,
        clientRequestId,
        members: selectedTemplate.members.map((member) => ({
          key: member.key,
          name: botTeamMemberName(selectedTemplate, member, t),
          ...(member.required === false && disabledMembers.has(member.key)
            ? { enabled: false }
            : {})
        })),
        rooms: selectedTemplate.rooms.map((room) => ({
          key: room.key,
          name: botTeamRoomName(selectedTemplate, room, t)
        }))
      }
      const result = await createBotGroupTeam(params)
      await refreshLocalCatalog()
      setSelectedTeamId(result.team.id)
      if (result.team.status === 'ready' && result.group) {
        await openBotGroup(result.group)
        onClose()
      }
    } catch (createError) {
      setError(botErrorText(createError))
    } finally {
      setCreatingRequestId(null)
      setBusy(false)
    }
  }

  const retry = async (team: BotGroupTeam): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await retryBotGroupTeam(team.id)
      await refreshLocalCatalog()
      setSelectedTeamId(result.team.id)
      if (result.team.status === 'ready' && result.group) {
        await openBotGroup(result.group)
        onClose()
      }
    } catch (retryError) {
      setError(botErrorText(retryError))
    } finally {
      setBusy(false)
    }
  }

  const openMainRoom = async (team: BotGroupTeam): Promise<void> => {
    try {
      await refreshBotHostGroups(ownBotHost().hostId)
      const group = readBotGroups().find((entry) => entry.id === team.mainGroupId)
      if (group) {
        await openBotGroup(group)
      }
    } catch (openError) {
      setError(botErrorText(openError))
    }
  }

  const remove = async (team: BotGroupTeam): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      if (await removeTeam(team)) {
        setSelectedTeamId(null)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="shrink-0 px-6 pt-4 pb-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('bots.teams.search', 'Search team templates')}
              aria-label={t('bots.teams.search', 'Search team templates')}
              inset="leadingIcon"
            />
          </div>
          <div className="-mx-1 mt-1 overflow-x-auto p-1 hover-scrollbar-x">
            <ToggleGroup
              type="single"
              orientation="horizontal"
              variant="chip"
              size="xs"
              spacing={1.5}
              value={category ?? 'all'}
              aria-label={t('bots.teams.filterCategory', 'Filter team templates by category')}
              className="w-max"
              onValueChange={(value) =>
                setCategory(BOT_GROUP_TEAM_CATEGORIES.find((option) => option === value) ?? null)
              }
            >
              <ToggleGroupItem value="all">{t('bots.teams.category.all', 'All')}</ToggleGroupItem>
              {BOT_GROUP_TEAM_CATEGORIES.map((option) => {
                const Icon = CATEGORY_ICONS[option]
                return (
                  <ToggleGroupItem key={option} value={option}>
                    <Icon className="size-3" aria-hidden />
                    {botTeamCategoryLabel(option, t)}
                  </ToggleGroupItem>
                )
              })}
            </ToggleGroup>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8 scrollbar-sleek">
          {teams.length > 0 ? (
            <section aria-labelledby="bot-team-list-heading">
              <h2
                id="bot-team-list-heading"
                className="mb-1.5 text-xs font-medium text-muted-foreground"
              >
                {t('bots.teams.yourTeams', 'Your teams')}
              </h2>
              <div className="space-y-1">
                {teams.map((team) => (
                  <button
                    key={team.id}
                    type="button"
                    disabled={busy}
                    onClick={() => chooseTeam(team)}
                    className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[current=true]:bg-accent"
                    data-current={team.id === selectedTeamId}
                  >
                    <span className="flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <UsersRound className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{team.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {t('bots.teams.memberCount', '{{count}} bots', {
                          count: team.members.filter((member) => member.status !== 'skipped').length
                        })}
                      </span>
                    </span>
                    <TeamStatusBadge team={team} />
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          <section className="mt-5" aria-labelledby="bot-team-templates-heading">
            <h2
              id="bot-team-templates-heading"
              className="mb-1.5 text-xs font-medium text-muted-foreground"
            >
              {t('bots.teams.builtIn', 'Built-in team templates')}
            </h2>
            <div role="listbox" aria-label={t('bots.teams.title', 'Team templates')}>
              {shown.map((template) => {
                const name = botTeamTemplateName(template, t)
                const lead = template.members.find((member) => member.key === template.leadKey)
                return (
                  <button
                    key={template.id}
                    type="button"
                    role="option"
                    disabled={busy}
                    aria-selected={template.id === selectedTemplate?.id && !selectedTeam}
                    onClick={() => chooseTemplate(template.id)}
                    className="group flex w-full items-center gap-3 rounded-md px-2 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring data-[current=true]:bg-accent"
                    data-current={template.id === selectedTemplate?.id && !selectedTeam}
                  >
                    {(() => {
                      const source = lead ? botTeamMemberSource(lead) : null
                      return source ? (
                        <BotTemplateMascot
                          template={source}
                          className="size-8 shrink-0 rounded-lg"
                        />
                      ) : (
                        <span className="flex size-8 items-center justify-center rounded-lg bg-muted">
                          <UsersRound className="size-4" />
                        </span>
                      )
                    })()}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{name}</span>
                        <Badge variant="referenceLabel">
                          {botTeamCategoryLabel(template.category, t)}
                        </Badge>
                      </span>
                      <span className="block truncate text-xs leading-5 text-muted-foreground">
                        {botTeamTemplateLine(template, t)}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {template.members.length} · {template.rooms.length}
                    </span>
                  </button>
                )
              })}
            </div>
            {shown.length === 0 ? (
              <p className="px-2 py-8 text-center text-sm text-muted-foreground">
                {t('bots.teams.noMatch', 'No team templates match “{{query}}”', { query })}
              </p>
            ) : null}
          </section>
        </div>
      </div>

      <aside className="flex min-h-0 w-[44%] min-w-110 shrink-0 border-l border-border">
        {shownTeam ? (
          <BotTeamProgress
            team={shownTeam}
            groupAvailable={Boolean(shownTeam.mainGroupId)}
            busy={busy}
            error={error}
            onRetry={() => void retry(shownTeam)}
            onOpenGroup={() => void openMainRoom(shownTeam)}
            onRemove={() => void remove(shownTeam)}
          />
        ) : selectedTemplate ? (
          <BotTeamTemplateDetail
            template={selectedTemplate}
            teamName={teamName}
            suggestedName={suggestedName}
            resolvedTeamName={resolvedTeamName}
            disabledMembers={disabledMembers}
            busy={busy}
            error={error}
            onNameChange={setTeamName}
            onMemberToggle={(key, checked) => {
              setDisabledMembers((current) => {
                const next = new Set(current)
                if (checked) {
                  next.delete(key)
                } else {
                  next.add(key)
                }
                return next
              })
            }}
            onCreate={() => void create()}
          />
        ) : null}
      </aside>
    </div>
  )
}
