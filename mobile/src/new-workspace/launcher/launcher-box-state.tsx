import { launcherAddMenu } from './launcher-add-menu'
import { AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { Keyboard } from 'react-native'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { LauncherAgentIcon, type LauncherBoxModel } from './LauncherBox'
import { botsNamed, launcherBotQuery, withoutBotQuery } from './launcher-bot-query'
import { PROMPT_NEEDS_NEWER_HOST } from '../creation/create-error-words'
import {
  launcherDetailsChanged,
  launcherPlaceChoice,
  launcherProjectChoice,
  launcherRunTarget,
  launcherTags,
  type LauncherBoxArgs
} from './launcher-box-choices'

function launcherCanSubmit(args: LauncherBoxArgs): boolean {
  const { bots, placement, agentSelection, busy } = args
  if (busy) {
    return false
  }
  if (bots.bot) {
    return args.reachable.desktop && !bots.away
  }
  if (bots.awaiting) {
    return false
  }
  if (!args.reachable.project || placement.missing || bots.missing) {
    return false
  }
  return placement.place ? agentSelection.canCreateWithAgent && !args.sshBlocked : args.canCreate
}

function launcherAgentButton(
  args: LauncherBoxArgs,
  agentNotice: string | undefined
): LauncherBoxModel['agent'] {
  const { agentSelection, models, openView } = args
  const { bot, bots, recipient } = args.bots
  const onPress = () => openView('agent')
  if (recipient) {
    return {
      label: recipient.name,
      detail: recipient.computer,
      icon: bot && (
        <MobileBotAvatar avatar={mobileBotAvatarSource(bot.bot, bot.hostKey)} size={18} circular />
      ),
      disabled: false,
      onPress
    }
  }
  return {
    label:
      agentNotice ??
      models.model?.label ??
      models.confirmingLabel ??
      agentSelection.selectedAgent.label,
    detail: models.effort?.label,
    icon: agentNotice ? null : <LauncherAgentIcon agentId={agentSelection.selectedAgent.id} />,
    disabled: args.sshBlocked && bots.length === 0,
    onPress
  }
}

/** A pick that went away speaks over how the last start went. */
function launcherNotice({
  t,
  bots,
  placement,
  error,
  groupPick,
  reachable
}: LauncherBoxArgs): string {
  if (bots.missing) {
    return t(
      'newWorkspace.launcher.botGone',
      'That bot is no longer available. Choose who should do this.'
    )
  }
  if (!bots.recipient && groupPick.missingNotice) {
    return groupPick.missingNotice
  }
  if (bots.away || (!bots.recipient && groupPick.missingName)) {
    // The line under the box says so of the launcher's own computer.
    return reachable.desktop
      ? t('projectAdmission.hostUnavailable', 'That computer isn’t reachable')
      : ''
  }
  return !bots.recipient && placement.missing && !placement.loading
    ? t(
        'newWorkspace.launcher.placeGoneNotice',
        'That workspace is no longer there. Choose where to start.'
      )
    : error
}

/** What the box shows and does for everything picked so far. */
export function launcherBoxState(args: LauncherBoxArgs): {
  box: LauncherBoxModel
  submit: LauncherBoxModel['submit']
  /** A new workspace, rather than a thread or a bot's chat. */
  startsNew: boolean
  /** Why no agent can be picked yet. */
  agentNotice: string | undefined
  /** A pick that went away speaks over how the last start went. */
  shownError: string
} {
  const {
    t,
    prompt,
    setPrompt,
    menu,
    setMenu,
    attachments,
    agentSelection,
    models,
    placement,
    bots,
    groupPick,
    setupScript,
    needsSetupChoice,
    projectPickerItems,
    selectedRepo,
    busy,
    lockWith,
    setError,
    openView
  } = args
  const group = groupPick.selected
  const agentNotice =
    args.sshBlocked && agentSelection.formNotice
      ? t('components.newWorktreeFormSheet.connectTargetFirst', 'Connect target first')
      : agentSelection.formNotice
  // While agents are still unknown nobody has chosen a terminal, so the task stays typeable.
  const terminal =
    agentSelection.canCreateWithAgent && agentSelection.selectedAgent.id === '__blank__'
  const { place } = placement
  const { bot, recipient } = bots
  const takesText = Boolean(recipient) || !terminal
  const addGroups = launcherAddMenu(args, takesText)
  const botQuery = takesText ? launcherBotQuery(prompt) : null
  const mentioned = botQuery === null ? [] : botsNamed(bots.bots, botQuery)
  const startsNew = !recipient && !bots.missing && !place && !placement.missing
  const needsPromptSupport = !recipient && !terminal && !!attachments.prompt
  const submit = {
    label: t('newWorkspace.launcher.start', 'Start'),
    // Words still on their way belong to this message.
    enabled:
      launcherCanSubmit(args) &&
      !attachments.pending &&
      (!takesText || !(attachments.wrongHost || attachments.refusal)) &&
      !args.dictation.busy &&
      !args.dictation.failed &&
      (!needsPromptSupport || args.projectCapabilities !== undefined) &&
      (Boolean(bot) || models.confirmingLabel === undefined),
    busy,
    onPress: lockWith(() => {
      if (
        needsPromptSupport &&
        !args.projectCapabilities?.includes(AGENT_LAUNCH_PROMPT_CARRY_RUNTIME_CAPABILITY)
      ) {
        setError(PROMPT_NEEDS_NEWER_HOST)
        return
      }
      setError('')
      Keyboard.dismiss()
      args.submit()
    })
  }
  const setupAsks =
    startsNew && !groupPick.pickedName && needsSetupChoice && setupScript.setupCommand !== null

  const box: LauncherBoxModel = {
    text: prompt,
    onTextChange: setPrompt,
    onPasteImages: attachments.onPasteImages,
    takesText,
    dictation: args.dictation,
    placeholder: recipient
      ? t('newWorkspace.launcher.messageBot', 'Message {{name}}', { name: recipient.name })
      : terminal
        ? t('newWorkspace.launcher.terminalTakesNoTask', 'Opens a blank terminal')
        : bots.bots.length > 0
          ? t('newWorkspace.launcher.promptOrBot', 'Describe a task, or @ a bot')
          : t('newWorkspace.launcher.prompt', 'Describe a task'),
    mentioned:
      mentioned.length > 0
        ? {
            bots: mentioned,
            onPick: (botKey) => {
              setError('')
              bots.pick(botKey)
              setPrompt(withoutBotQuery(prompt))
            }
          }
        : null,
    project: launcherProjectChoice(args),
    place: launcherPlaceChoice(args, startsNew),
    runTarget: launcherRunTarget(args),
    details:
      startsNew &&
      !groupPick.withoutProject &&
      (group || (groupPick.pickedName == null && selectedRepo))
        ? { changed: launcherDetailsChanged(args), onPress: () => openView('details') }
        : null,
    tags: [...(startsNew ? launcherTags(args) : []), ...(takesText ? attachments.tags : [])],
    setupAsk: setupAsks
      ? {
          command: setupScript.setupCommand ?? '',
          decision: setupScript.setupDecisionChoice,
          onDecide: lockWith(setupScript.setSetupDecisionChoice)
        }
      : null,
    attach: addGroups.length ? { groups: addGroups, busy: !!attachments.pending } : null,
    agent: launcherAgentButton(args, agentNotice),
    submit,
    menu,
    onMenuChange: (next) => {
      if (next) {
        setError('')
      }
      // The whole list says where each project is; the menu has only names.
      if (
        next === 'project' &&
        new Set(projectPickerItems.map(({ label }) => label)).size < projectPickerItems.length
      ) {
        openView('project')
        return
      }
      setMenu(next)
    }
  }

  return {
    box,
    submit,
    startsNew,
    agentNotice,
    shownError:
      takesText && attachments.wrongHost
        ? t(
            'newWorkspace.launcher.attachmentHostChanged',
            'These files are on another computer. Switch back or remove and reattach them.'
          )
        : (takesText && attachments.refusal) || launcherNotice(args)
  }
}
