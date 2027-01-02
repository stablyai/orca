import { useEffect, useState } from 'react'
import { View } from 'react-native'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  MobileNativeChatModelSearchList,
  modelListNeedsSearch
} from '../../session/native-chat/input/session-options/MobileNativeChatModelSearchList'
import { SessionOptionSummaryRow } from '../../session/native-chat/input/session-options/MobileNativeChatSessionOptionRows'
import { mobileSessionOptionSummaryValue } from '../../session/native-chat/input/session-options/mobile-native-chat-session-option-labels'
import { useMoreModelsShown } from '../../session/native-chat/input/session-options/use-more-models-shown'
import { useThemedStyles } from '../../theme/themed-styles'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'
import { LauncherSearchSheet } from './LauncherSearchSheet'
import { launcherStylesSheet } from './launcher-styles'
import {
  LauncherPickerHome,
  LauncherPickerOption,
  launcherDefaultRow,
  launcherListRow
} from './LauncherPickerPages'
import { useLauncherPickerRows } from './use-launcher-picker-rows'
import type { LauncherPickerBack } from './launcher-navigation'
import type { LauncherBot } from './use-launcher-bots'
import type { LauncherModels } from './use-launcher-models'

type Page = 'home' | 'agent' | 'model' | 'effort' | 'contextWindow'

/** Who does it: the chat's options sheet with bots among the agents, and one search over all of them. */
export function LauncherModelPicker(props: {
  visible: boolean
  agents: readonly NewWorktreeAgentOption[]
  selectedAgentId: string
  onConfirmAgent: () => void
  notice?: string
  onRetry?: () => void
  models: LauncherModels
  bots: readonly LauncherBot[]
  pickedBotKey: string | null
  onPickAgent: (agent: NewWorktreeAgentOption, model?: string, effort?: string) => void
  onPickBot: (botKey: string) => void
  onClose: () => void
  back: LauncherPickerBack
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(launcherStylesSheet)
  const { models, bots, agents, selectedAgentId, pickedBotKey, visible, onClose } = props
  const [page, setPage] = useState<Page>('home')
  const [searching, setSearching] = useState(false)
  const [wasVisible, setWasVisible] = useState(visible)
  if (visible !== wasVisible) {
    setWasVisible(visible)
    setSearching(false)
    if (visible) {
      setPage('home')
    }
  }
  const goHome = () => setPage('home')
  useBackClaim(
    visible && !searching && page !== 'home'
      ? () => {
          goHome()
          return true
        }
      : null
  )
  const { back } = props
  useEffect(() => {
    back.current = !visible
      ? null
      : searching
        ? () => setSearching(false)
        : page !== 'home'
          ? goHome
          : null
    return () => {
      back.current = null
    }
  })
  const homeAfter = (act: () => void) => () => {
    act()
    setSearching(false)
    goHome()
  }
  const { agentById, botRow, botDetail, agentRow, searchAll } = useLauncherPickerRows({
    models,
    bots,
    agents,
    selectedAgentId,
    pickedBotKey,
    after: homeAfter,
    onPickAgent: props.onPickAgent,
    onPickBot: props.onPickBot
  })
  const selectedAgent = agentById.get(selectedAgentId)
  const model = models.options.find(({ id }) => id === 'model')
  const effort = models.options.find(({ id }) => id === 'effort')
  const contextWindow = models.options.find(({ id }) => id === 'contextWindow')
  const open = models.options.find(({ id }) => id === page)
  const moreModels = useMoreModelsShown(model)
  const searchesModels = page === 'model' && modelListNeedsSearch(model)
  const defaultLabel = t('chat.sessionOptionRows.defaultMarker', 'Default')
  const setOption = (option: SessionOptionDescriptor, value: string | undefined) =>
    homeAfter(() => {
      if (option !== model) {
        props.onConfirmAgent()
        if (option === contextWindow) {
          models.pickContextWindow(value)
        } else {
          models.pickEffort(value)
        }
      } else if (selectedAgent) {
        props.onPickAgent(selectedAgent, value)
      }
    })()
  const summaryRow = (option: SessionOptionDescriptor, to: Page) => (
    <SessionOptionSummaryRow
      key={option.id}
      label={titles[to]}
      // Unknown here is not unset: the agent starts on a default this computer hasn't named.
      value={
        option.valueSource === 'unknown' ? defaultLabel : mobileSessionOptionSummaryValue(option, t)
      }
      valueLines={to === 'model' ? 3 : undefined}
      disabled={false}
      onPress={() => setPage(to)}
    />
  )
  const titles: Record<Page, string> = {
    home: t('chat.sessionOptionPickers.title', 'Chat options'),
    agent: t('chat.sessionOptionPickers.agent', 'Agent'),
    model: t('chat.sessionOptionCopy.model', 'Model'),
    effort: t('chat.sessionOptionCopy.effort', 'Effort'),
    contextWindow: t('chat.sessionOptionCopy.contextWindow', 'Context window')
  }
  const searchLabel =
    bots.length > 0
      ? t('newWorkspace.launcher.searchModelsAndBots', 'Search models and bots')
      : t('newWorkspace.launcher.searchModels', 'Search models')

  return (
    <>
      <BottomDrawer
        visible={visible}
        interactive={!searching}
        onClose={onClose}
        scrollResetKey={page}
        fillAvailable={searchesModels}
        contentScrollable={!searchesModels}
        zIndex={1060}
      >
        <SheetHeader
          title={titles[page]}
          {...(page === 'home'
            ? {}
            : { onBack: { label: t('common.back', 'Back'), onPress: goHome } })}
          trailing={{ label: t('common.done', 'Done'), onPress: onClose }}
        />
        <View style={styles.pageTop} />
        <View style={searchesModels && styles.results}>
          {page === 'home' ? (
            <LauncherPickerHome
              title={titles.agent}
              searchLabel={searchLabel}
              notice={props.notice}
              agent={selectedAgent}
              agentId={selectedAgentId}
              bots={bots}
              pickedBotKey={pickedBotKey}
              botRow={botRow}
              botDetail={botDetail}
              onOpenAgent={() => setPage('agent')}
              onSearch={() => setSearching(true)}
            >
              {model ? summaryRow(model, 'model') : null}
              {effort ? summaryRow(effort, 'effort') : null}
              {contextWindow ? summaryRow(contextWindow, 'contextWindow') : null}
            </LauncherPickerHome>
          ) : page === 'agent' ? (
            <ListGroup separatorInset={LIST_LEADING_INSET}>
              {props.notice ? (
                <ListRow
                  key="notice"
                  title={props.notice}
                  value={props.onRetry ? t('common.retry', 'Retry') : undefined}
                  onPress={props.onRetry}
                />
              ) : null}
              {agents.map((agent) =>
                launcherListRow({
                  ...agentRow(agent),
                  selected: !pickedBotKey && selectedAgentId === agent.id,
                  // Picking the one already picked keeps its model.
                  ...(!pickedBotKey && selectedAgentId === agent.id
                    ? { onPress: homeAfter(props.onConfirmAgent) }
                    : {})
                })
              )}
            </ListGroup>
          ) : !open ? null : searchesModels ? (
            <>
              {open.valueSource === 'default' ? null : (
                <ListGroup style={styles.aboveSearch}>
                  {launcherDefaultRow(open, defaultLabel, () => setOption(open, undefined))}
                </ListGroup>
              )}
              <MobileNativeChatModelSearchList
                model={open}
                disabled={false}
                moreChoices={moreModels}
                onSetOption={(value) => setOption(open, String(value))}
              />
            </>
          ) : (
            <LauncherPickerOption
              option={open}
              defaultLabel={defaultLabel}
              moreChoices={moreModels}
              onSetOption={(value) => setOption(open, value)}
              onInvokeAction={goHome}
            />
          )}
        </View>
      </BottomDrawer>
      <LauncherSearchSheet
        visible={visible && searching}
        placeholder={searchLabel}
        onClose={() => setSearching(false)}
        onSearch={models.onSearch}
      >
        {searchAll}
      </LauncherSearchSheet>
    </>
  )
}
