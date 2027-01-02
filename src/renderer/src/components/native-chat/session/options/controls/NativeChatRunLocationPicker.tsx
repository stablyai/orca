import { ChevronDown, Cloud, Laptop } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useHostStructuredAgent } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import {
  cloudChatAgentFor,
  cloudChatProvider,
  isCloudChatAgent,
  launchSettingsAgent
} from '#shared/agent-launch/cloud/cloud-chat-agent'
import { NativeChatCloudWorkersItem } from './NativeChatCloudWorkersItem'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'

const LOCAL_TARGET = { kind: 'local' } as const

/** Where the next message runs: with the local agent, or in its vendor's cloud. Each side is its own
 *  agent of the chat, so a pick is an agent switch and the conversation goes along. */
export function NativeChatRunLocationPicker({
  harnessSwitch
}: {
  harnessSwitch: NativeChatHarnessSwitchControl
}): React.JSX.Element | null {
  const t = useTranslate()
  const { selectedAgent } = harnessSwitch
  const inCloud = isCloudChatAgent(selectedAgent)
  const localAgent = launchSettingsAgent(selectedAgent)
  const cloudAgent = cloudChatAgentFor(localAgent)
  const offered = useHostStructuredAgent(harnessSwitch.target ?? LOCAL_TARGET, cloudAgent ?? '')
  // A cloud chat never asks before it acts, so a team that blocks that has Local only.
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.agentFullAccess)
  if (
    !cloudAgent ||
    harnessSwitch.unavailable ||
    (!inCloud && (!offered || blocked || harnessSwitch.localOnly))
  ) {
    return null
  }
  const title = t('components.native-chat.runLocation.title', 'Where this chat runs')
  const local = t('components.native-chat.runLocation.local', 'Local')
  const cloud = t('components.native-chat.runLocation.cloud', 'Cloud')
  const current = inCloud ? cloud : local
  const Icon = inCloud ? Cloud : Laptop
  const choices = [
    {
      agent: localAgent,
      icon: Laptop,
      label: local,
      description: t(
        'components.native-chat.runLocation.localDescription',
        'Works on the files in this workspace'
      )
    },
    {
      agent: cloudAgent,
      icon: Cloud,
      label: cloud,
      description: cloudChatProvider(cloudAgent).returnsChanges
        ? t(
            'components.native-chat.runLocation.cloudPushesDescription',
            "Runs in {{agent}}'s cloud on a copy of your GitHub repo. It can push a branch and open a pull request without asking.",
            { agent: structuredAgentLabel(localAgent) }
          )
        : t(
            'components.native-chat.runLocation.cloudChangesStayDescription',
            "Runs in {{agent}}'s cloud on a copy of your GitHub repo. File changes it makes stay there.",
            { agent: structuredAgentLabel(localAgent) }
          )
    }
  ]
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={t(
                'components.native-chat.composer.pillAccessibleName',
                '{{value0}} {{value1}}',
                { value0: title, value1: current }
              )}
              className="min-w-0 shrink"
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span data-composer-label className="truncate">
                {current}
              </span>
              <ChevronDown className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4} collisionPadding={8}>
          {title}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="top"
        collisionPadding={8}
        className="w-72 max-w-(--radix-dropdown-menu-content-available-width)"
      >
        <DropdownMenuRadioGroup aria-label={title} value={selectedAgent}>
          {choices.map((choice) => (
            <DropdownMenuRadioItem
              key={choice.agent}
              value={choice.agent}
              onSelect={() => {
                if (choice.agent !== selectedAgent) {
                  void harnessSwitch.switchTo(choice.agent).then((moved) => {
                    if (!moved) {
                      toast.error(
                        t(
                          'components.native-chat.runLocation.moveFailed',
                          "Couldn't change where this chat runs. Try again."
                        )
                      )
                    }
                  })
                }
              }}
            >
              <div className="min-w-0 py-0.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <choice.icon className="size-3.5 shrink-0" aria-hidden />
                  <span>{choice.label}</span>
                </span>
                <div className="text-xs font-normal text-muted-foreground">
                  {choice.description}
                </div>
              </div>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {!inCloud && harnessSwitch.sessionId ? (
          <NativeChatCloudWorkersItem
            target={harnessSwitch.target ?? LOCAL_TARGET}
            sessionId={harnessSwitch.sessionId}
            agentLabel={structuredAgentLabel(localAgent)}
          />
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
