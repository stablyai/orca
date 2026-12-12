import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Alert, View } from 'react-native'
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { directRouteCopy } from '../../../../../src/shared/remote-runtime/routes/direct-route-copy'
import type { RouteCommand } from '../../../../../src/shared/remote-runtime/routes/route-commands'
import type {
  RouteEdit,
  RouteNotice,
  RouteProblem,
  RouteRow
} from '../../../../../src/shared/remote-runtime/routes/route-preferences'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { TextField } from '../../../components/composer-input/TextField'
import { groupFieldStylesSheet } from '../../../components/composer-input/composer-input-styles'
import { ListRow } from '../../../components/list/ListGroup'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { DragReorderList } from '../../../components/reorder/DragReorderList'
import { setDragReorderScrollEnabled } from '../../../components/reorder/drag-reorder-scroll-lock'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../../../settings/settings-screen-frame'
import { spacing } from '../../../theme/mobile-theme'
import { useThemedStyles } from '../../../theme/themed-styles'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { MobileAddressActions, MobileAddressRow } from './MobileAddressRow'

type Routes = NonNullable<RpcClient['directRoutes']>
type Page =
  | { kind: 'list' }
  | { kind: 'actions'; id: string }
  | { kind: 'input'; id?: string; address: string }

type AddressProps = { routes: Routes; relay: boolean; hasRelay: boolean }
export function HostConnectionAddresses({ routes, relay, hasRelay }: AddressProps) {
  const [open, setOpen] = useState(false)
  const snapshot = useSyncExternalStore(routes.subscribe, routes.read)
  const copy = directRouteCopy(useMobileTranslation())
  const active = snapshot.routes.find((row) => row.id === snapshot.activeId)
  const current =
    active ?? snapshot.routes.find((row) => row.id === snapshot.pinnedId) ?? snapshot.routes[0]
  const subtitle = relay ? copy.relay : current?.address
  return (
    <>
      <ListRow
        title={copy.title}
        value={String(snapshot.routes.length)}
        subtitle={subtitle}
        accessibilityLabel={[copy.title, snapshot.routes.length, subtitle]
          .filter(Boolean)
          .join(', ')}
        subtitleMono={!relay}
        navigates
        onPress={() => setOpen(true)}
      />
      <BottomDrawer
        visible={open}
        onClose={() => setOpen(false)}
        fillAvailable
        contentScrollable={false}
        dragContentToDismiss={false}
      >
        <AddressSheet
          routes={routes}
          relay={relay}
          hasRelay={hasRelay}
          close={() => setOpen(false)}
        />
      </BottomDrawer>
    </>
  )
}

function AddressSheet({ routes, relay, hasRelay, close }: AddressProps & { close: () => void }) {
  const t = useMobileTranslation()
  const copy = directRouteCopy(t)
  const fields = useThemedStyles(groupFieldStylesSheet)
  const snapshot = useSyncExternalStore(routes.subscribe, routes.read)
  const [page, setPage] = useState<Page>({ kind: 'list' })
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [error, setError] = useState<RouteProblem>()
  const [notice, setNotice] = useState<RouteNotice>()
  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(0)
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollOffsetY.value = event.contentOffset.y
  })
  const onDragActiveChange = useCallback(
    (active: boolean) => setDragReorderScrollEnabled(scrollRef, !active),
    [scrollRef]
  )
  const show = (next: Page): void => {
    setPage(next)
    setError(undefined)
    setNotice(undefined)
    scrollRef.current?.scrollTo({ y: 0, animated: false })
  }
  const back = (): void => show({ kind: 'list' })
  const execute = async (command: RouteCommand): Promise<void> => {
    if (lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const result = await routes.run(command)
      if (!result.ok) {
        setError(result.problem)
      } else {
        if (page.kind !== 'list') {
          back()
        }
        setNotice(result.notice)
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const edit = (operation: RouteEdit): void => {
    void execute({ kind: 'mutateRoutes', revision: snapshot.revision, edit: operation })
  }
  const save = (): void => {
    if (page.kind === 'input' && page.address.trim()) {
      edit({
        kind: 'save',
        address: page.address,
        id: page.id,
        allowInsecure: error === 'insecure'
      })
    }
  }
  const remove = (row: RouteRow): void => {
    const hint =
      row.id === snapshot.activeId || row.id === snapshot.pinnedId
        ? [row.address, copy.replaceHint].join('\n')
        : row.address
    Alert.alert(copy.removeHint, hint, [
      { text: copy.cancel, style: 'cancel' },
      {
        text: copy.remove,
        style: 'destructive',
        onPress: () => edit({ kind: 'remove', id: row.id })
      }
    ])
  }
  const selected = page.kind === 'actions' ? snapshot.routes.find((r) => r.id === page.id) : null
  const title =
    page.kind === 'input' ? (page.id ? copy.edit : copy.add) : selected ? copy.actions : copy.title
  return (
    <>
      <SheetHeader
        title={title}
        onBack={
          page.kind === 'list' ? undefined : { label: copy.title, onPress: back, disabled: busy }
        }
        trailing={
          page.kind === 'input'
            ? {
                label: error === 'insecure' ? copy.allow : copy.save,
                onPress: save,
                disabled: busy || !page.address.trim(),
                busy
              }
            : { label: t('common.done', 'Done'), onPress: close, disabled: busy, busy }
        }
      />
      <Animated.ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: spacing.xl }}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
        onContentSizeChange={(_width, height) => {
          scrollContentHeight.value = height
        }}
      >
        {error ? <SettingsNote error>{copy[error]}</SettingsNote> : null}
        {notice ? <SettingsNote>{copy[notice]}</SettingsNote> : null}
        {page.kind === 'input' ? (
          <SettingsSection first>
            <TextField
              label={t('host.edit.address', 'Address')}
              value={page.address}
              editable={!busy}
              onChangeText={(address) => {
                setPage({ ...page, address })
                setError(undefined)
              }}
              placeholder={copy.placeholder}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              keyboardType="url"
              returnKeyType="done"
              onSubmitEditing={save}
              style={fields.line}
            />
          </SettingsSection>
        ) : selected ? (
          <MobileAddressActions
            row={selected}
            snapshot={snapshot}
            disabled={busy}
            run={(command) => void execute(command)}
            change={edit}
            onEdit={() =>
              show({
                kind: 'input',
                id: selected.id,
                address: selected.address.endsWith('/…') ? '' : selected.address
              })
            }
            onRemove={() => remove(selected)}
          />
        ) : (
          <>
            <SettingsSection
              first
              footer={
                snapshot.pinnedId
                  ? copy.pinHint
                  : snapshot.temporary
                    ? copy.temporaryHint
                    : copy.order
              }
            >
              <DragReorderList
                items={snapshot.routes}
                itemKey={(row) => row.id}
                rowHeight={72}
                isMoveDisabled={() => busy}
                canMove={() => snapshot.routes.length > 1}
                scrollRef={scrollRef}
                scrollOffsetY={scrollOffsetY}
                scrollContentHeight={scrollContentHeight}
                onDragActiveChange={onDragActiveChange}
                onReorder={(ids) => edit({ kind: 'reorder', ids })}
                renderRow={(row) => (
                  <MobileAddressRow
                    row={row}
                    snapshot={snapshot}
                    disabled={busy}
                    onPress={() => show({ kind: 'actions', id: row.id })}
                  />
                )}
              />
              {hasRelay && !snapshot.pinnedId ? (
                <ListRow
                  key="relay"
                  title={copy.relay}
                  subtitle={copy.relayLast}
                  value={relay ? copy.active : undefined}
                />
              ) : null}
            </SettingsSection>
            <SettingsSection>
              {snapshot.temporary || snapshot.pinnedId ? (
                <ListRow
                  key="auto"
                  title={copy.auto}
                  disabled={busy}
                  accent
                  onPress={() => edit({ kind: 'pin', id: null })}
                />
              ) : null}
              <ListRow
                key="add"
                title={copy.add}
                disabled={busy}
                accent
                onPress={() => show({ kind: 'input', address: '' })}
              />
              <ListRow
                key="refresh"
                title={copy.refresh}
                disabled={busy}
                onPress={() => void execute({ kind: 'refreshRoutes' })}
              />
              {snapshot.hasHidden ? (
                <ListRow
                  key="restore"
                  title={copy.restore}
                  disabled={busy}
                  onPress={() => edit({ kind: 'restore' })}
                />
              ) : null}
            </SettingsSection>
          </>
        )}
        {busy && (
          <View style={{ marginTop: spacing.md }}>
            <ActivityIndicator />
          </View>
        )}
      </Animated.ScrollView>
    </>
  )
}
