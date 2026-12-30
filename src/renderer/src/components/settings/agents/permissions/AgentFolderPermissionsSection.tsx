import { useState } from 'react'
import { ChevronDown, Folder, Plus, Settings2, Trash2 } from 'lucide-react'
import type { AgentLaunchSettingsMutation } from '#shared/agent-launch/choices/agent-launch-settings'
import {
  agentPermissionChoices,
  PERMISSION_CHOICE_AGENTS,
  type AgentPermissionChoice
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import {
  isValidAgentPermissionFolderPath,
  normalizeAgentPermissionFolderPath,
  type AgentPermissionScopeOverride
} from '#shared/agent-launch/permissions/agent-permission-scopes'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import {
  AgentPermissionChoiceItems,
  AgentPermissionChoiceName,
  useShownPermissionChoice
} from '../../../agent/launch-settings/AgentPermissionChoiceItems'
import { ScopedAgentPermissionOverridesList } from './ScopedAgentPermissionOverridesList'

const INHERIT_VALUE = 'inherit'

export function AgentFolderPermissionsSection({
  folders,
  chatOwnSupported = false,
  onMutate
}: {
  folders: Readonly<Record<string, AgentPermissionScopeOverride>>
  chatOwnSupported?: boolean
  onMutate: (mutation: AgentLaunchSettingsMutation) => void
}): React.JSX.Element {
  const t = useTranslate()
  const shownChoice = useShownPermissionChoice()
  const [draftPath, setDraftPath] = useState('')
  const [draftChoice, setDraftChoice] = useState<AgentPermissionChoice>('full-access')
  const [pathError, setPathError] = useState<string | null>(null)

  const ownLabel = t('settings.agents.permissionEachOwn', "Each agent's own settings")
  const inheritLabel = t('settings.agents.folderPermissions.inheritGlobal', 'Inherit global')
  const sortedEntries = Object.entries(folders).sort(([left], [right]) => left.localeCompare(right))

  const handleAddFolder = (): void => {
    const trimmed = draftPath.trim()
    const normalized = isValidAgentPermissionFolderPath(trimmed)
      ? normalizeAgentPermissionFolderPath(trimmed, { rejectTraversal: true })
      : null
    if (!normalized) {
      setPathError(
        t(
          'settings.agents.folderPermissions.invalidPath',
          'Enter an absolute folder path on this host without .. segments.'
        )
      )
      return
    }
    setPathError(null)
    setDraftPath('')
    onMutate({ type: 'folder-permission', folderPath: normalized, choice: draftChoice })
  }

  return (
    <section className="space-y-3 pt-4">
      <div className="space-y-1">
        <h4 className="text-xs font-semibold text-foreground">
          {t('settings.agents.folderPermissions.title', 'Folder overrides')}
        </h4>
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.agents.folderPermissions.description',
            'Override agent permissions for an absolute folder path and its subfolders on this host. Most specific matching path wins.'
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={draftPath}
          onChange={(event) => {
            setDraftPath(event.target.value)
            if (pathError) {
              setPathError(null)
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              handleAddFolder()
            }
          }}
          placeholder={t('settings.agents.folderPermissions.placeholder', '/home/user/project-a')}
          aria-label={t('settings.agents.folderPermissions.pathInputLabel', 'Absolute folder path')}
          variant="code"
          density="compact"
          className="min-w-52 flex-1"
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={t(
                'settings.agents.folderPermissions.newFolderPermission',
                'Permission for new folder rule'
              )}
              className="w-44 justify-between"
            >
              <AgentPermissionChoiceName choice={draftChoice} ownLabel={ownLabel} truncate />
              <ChevronDown className="size-3 shrink-0" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" collisionPadding={8} className="w-72">
            <DropdownMenuRadioGroup value={shownChoice(draftChoice) ?? ''}>
              <AgentPermissionChoiceItems
                choices={['ask', 'accept-edits', 'auto', 'full-access', 'own']}
                ownLabel={ownLabel}
                chatOwnSupported={chatOwnSupported}
                onSelect={setDraftChoice}
              />
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button type="button" variant="outline" size="xs" onClick={handleAddFolder}>
          <Plus className="size-3" />
          {t('settings.agents.folderPermissions.addButton', 'Add folder')}
        </Button>
      </div>

      {pathError ? (
        <p role="alert" className="text-xs text-destructive">
          {pathError}
        </p>
      ) : null}

      {sortedEntries.length > 0 ? (
        <div className="space-y-2">
          {sortedEntries.map(([folderPath, scope]) => {
            const addableAgents = PERMISSION_CHOICE_AGENTS.filter(
              (agent) => scope.overrides?.[agent] === undefined
            )
            return (
              <div
                key={folderPath}
                className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate font-mono text-xs text-foreground" title={folderPath}>
                      {folderPath}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="w-44 justify-between"
                        >
                          {scope.default ? (
                            <AgentPermissionChoiceName
                              choice={scope.default}
                              ownLabel={ownLabel}
                              truncate
                            />
                          ) : (
                            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                              <Settings2 className="size-3.5 shrink-0" aria-hidden />
                              <span className="truncate">{inheritLabel}</span>
                            </span>
                          )}
                          <ChevronDown className="size-3 shrink-0" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" collisionPadding={8} className="w-72">
                        <DropdownMenuRadioGroup
                          value={
                            scope.default
                              ? (shownChoice(scope.default) ?? INHERIT_VALUE)
                              : INHERIT_VALUE
                          }
                        >
                          <DropdownMenuRadioItem
                            value={INHERIT_VALUE}
                            onSelect={() =>
                              onMutate({
                                type: 'folder-permission',
                                folderPath,
                                choice: 'inherit'
                              })
                            }
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <Settings2 className="size-3.5 shrink-0" aria-hidden />
                              <span>{inheritLabel}</span>
                            </span>
                          </DropdownMenuRadioItem>
                          <DropdownMenuSeparator />
                          <AgentPermissionChoiceItems
                            choices={['ask', 'accept-edits', 'auto', 'full-access', 'own']}
                            ownLabel={ownLabel}
                            chatOwnSupported={chatOwnSupported}
                            onSelect={(choice) =>
                              onMutate({ type: 'folder-permission', folderPath, choice })
                            }
                          />
                        </DropdownMenuRadioGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    {addableAgents.length > 0 ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-label={t(
                              'settings.agents.folderPermissions.addAgentOverride',
                              'Add agent override for {{path}}',
                              { path: folderPath }
                            )}
                          >
                            <Plus className="size-3" />
                            {t('settings.agents.folderPermissions.agentButton', 'Agent')}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          <div className="scrollbar-sleek max-h-64 overflow-y-auto">
                            {addableAgents.map((agent) => (
                              <DropdownMenuItem
                                key={agent}
                                onSelect={() => {
                                  const choices = agentPermissionChoices(agent)
                                  onMutate({
                                    type: 'folder-permission',
                                    folderPath,
                                    agent,
                                    choice: choices.includes('full-access') ? 'full-access' : 'ask'
                                  })
                                }}
                              >
                                {getAgentLabel(agent)}
                              </DropdownMenuItem>
                            ))}
                          </div>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t(
                        'settings.agents.folderPermissions.removeFolder',
                        'Remove folder override for {{path}}',
                        { path: folderPath }
                      )}
                      onClick={() => onMutate({ type: 'folder-permission-remove', folderPath })}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>

                <ScopedAgentPermissionOverridesList
                  overrides={scope.overrides}
                  ownLabel={ownLabel}
                  chatOwnSupported={chatOwnSupported}
                  indent
                  removeLabel={(agent) =>
                    t(
                      'settings.agents.folderPermissions.removeAgentOverride',
                      'Remove {{agent}} override for {{path}}',
                      { agent, path: folderPath }
                    )
                  }
                  onChange={(agent, choice) =>
                    onMutate({ type: 'folder-permission', folderPath, agent, choice })
                  }
                  onRemove={(agent) =>
                    onMutate({ type: 'folder-permission', folderPath, agent, choice: 'inherit' })
                  }
                />
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
