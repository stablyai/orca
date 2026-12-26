import { useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { ArrowDown, ArrowUp } from 'lucide-react-native'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useHostQuery } from '../../query/host-query'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../catalog/host-list-queries'
import { hostProjectSectionsQuery } from '../catalog/use-host-project-sections'
import type { WorkspaceOptionsModel } from './workspace-options-model'
import {
  getExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../src/shared/execution-host/execution-host'
import { projectOrderLists } from '../../../../src/shared/sidebar-list/catalog/mobile-project-order'
import { moveProject } from '../../worktree/project-sections/project-sections-operations'

export function ProjectOrderEditor({
  host
}: {
  host: WorkspaceOptionsModel['orderHosts'][number]
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const query = useHostQuery(hostProjectSectionsQuery, host, HOST_LIST_TARGET, NO_HOST_LIST_INPUT, {
    staleTime: 0
  })
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const writing = useRef(false)
  const catalog = query.data?.sections
  if (!catalog || query.isError || host.client.getState() !== 'connected') {
    return null
  }
  const lists = projectOrderLists(catalog)
  async function save(list: (typeof lists)[number], index: number, delta: 1 | -1) {
    if (writing.current) {
      return
    }
    writing.current = true
    setBusy(true)
    setFailed(false)
    try {
      if (!(await moveProject(host.client, list.items[index].id, list.expected, delta))) {
        setFailed(true)
      }
    } catch {
      setFailed(true)
    } finally {
      await query.refetch()
      writing.current = false
      setBusy(false)
    }
  }
  return (
    <>
      {failed && (
        <ListRow
          title={t(
            'hostScreen.workspaceOptionsSheet.orderFailed',
            'Could not confirm the order. Check the computer and try again.'
          )}
          wrapTitle
        />
      )}
      {lists.map((list) => {
        const executionHost = host.executionHosts?.find((entry) => entry.id === list.hostId)
        if (host.executionHosts && !executionHost) {
          return null
        }
        const owner =
          list.hostId === LOCAL_EXECUTION_HOST_ID
            ? null
            : (executionHost?.label ?? getExecutionHostLabel(list.hostId))
        return (
          <View key={list.key}>
            <SectionHeader title={[host.label, owner, list.name].filter(Boolean).join(' · ')} />
            <ListGroup>
              {list.items.map((repo, index) => (
                <ListRow
                  key={repo.id}
                  title={repo.displayName}
                  accessory={
                    <View style={{ flexDirection: 'row' }}>
                      {([-1, 1] as const).map((delta) => {
                        const disabled = busy || query.isFetching || !list.items[index + delta]
                        const Icon = delta === 1 ? ArrowDown : ArrowUp
                        const label =
                          delta === 1
                            ? t('components.dragReorderRow.moveDown', 'Move down')
                            : t('components.dragReorderRow.moveUp', 'Move up')
                        return (
                          <Pressable
                            key={delta}
                            accessibilityRole="button"
                            accessibilityLabel={label + ' ' + repo.displayName}
                            disabled={disabled}
                            accessibilityState={{ disabled }}
                            onPress={() => void save(list, index, delta)}
                            style={{ padding: spacing.md, opacity: disabled ? 0.3 : 1 }}
                          >
                            <Icon size={18} color={colors.textSecondary} />
                          </Pressable>
                        )
                      })}
                    </View>
                  }
                />
              ))}
            </ListGroup>
          </View>
        )
      })}
    </>
  )
}
