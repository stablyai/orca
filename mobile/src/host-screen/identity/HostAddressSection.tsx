import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { FlatList, StyleSheet, View } from 'react-native'
import { ChevronDown, Pencil, Pin, Plus } from 'lucide-react-native'
import { KeyedBottomDrawer } from '../../components/bottom-drawer/keyed-bottom-drawer'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { ListRow } from '../../components/list/ListGroup'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { TextInputSheetContent } from '../../components/sheets/TextInputModal'
import { addressChoices, directAddress, type HostAddress } from '../../host-catalog/host-addresses'
import type { HostProfile } from '../../host-catalog/host-profile'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { SettingsEmptyRow, SettingsSection } from '../../settings/settings-screen-frame'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { mobileConnectionPathLabel } from '../../transport/connection/mobile-connection-path-label'
import { displayHostEndpoint } from '../../transport/hosts/host-endpoint'
import { resolveHostEndpointEdit } from '../../transport/hosts/host-endpoint-edit'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

type Props = {
  host: HostProfile
  client: RpcClient | null
  children: ReactNode
  onSelect: (endpoint: string | null) => void
  onPin: (address: string, pinned: boolean) => void
  saving: boolean
}

function addressLabel(address: string): string {
  return address.startsWith('wss://') ? address : displayHostEndpoint(address)
}

export function HostAddressSection({ host, client, children, onSelect, onPin, saving }: Props) {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }),
    [locale]
  )
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [expanded, setExpanded] = useState(false)
  const [showPins, setShowPins] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [query, setQuery] = useState('')
  const [input, setInput] = useState<string | null>(null)
  const activePath = useSyncExternalStore(
    (notify) => client?.onStateChange(notify) ?? (() => {}),
    () => (client?.getState() === 'connected' ? client.getActivePath?.() : undefined)
  )
  const automatic = host.directEndpointOrigin !== 'manual'
  const savedAddress = directAddress(host.endpoint)
  const selectedAddress = automatic ? null : savedAddress
  const { all, pinned, pinnedPreview, recentPreview } = useMemo(() => addressChoices(host), [host])
  const visiblePins = showPins ? pinned : pinnedPreview
  const searchable = all.length > 10
  const search = searchable ? query.trim().toLowerCase() : ''
  const matches = search ? all.filter((item) => item.address.toLowerCase().includes(search)) : all
  const edit = input === null ? null : resolveHostEndpointEdit(host.endpoint, input, t)
  const closeDrawer = () => {
    setShowAll(false)
    setInput(null)
  }
  const autoTitle = t('host.edit.autoAddress', 'Update automatically')
  const pending = host.directEndpointOrigin === undefined
  const autoHelp = pending
    ? t(
        'host.edit.autoAddressPendingHelp',
        'Updates start when your computer confirms this address. Tap here to allow verified replacements now.'
      )
    : t(
        'host.edit.autoAddressHelp',
        'Once connected, Orca asks your computer for new addresses and verifies them before switching.'
      )
  const title = t('host.edit.address', 'Address')
  const mode = pending
    ? t('host.edit.autoAddressPending', 'Auto (pending)')
    : automatic
      ? autoTitle
      : t('host.edit.manualAddress', 'Manual')
  const summary = [
    savedAddress && addressLabel(savedAddress),
    activePath && mobileConnectionPathLabel(activePath, t).replaceAll(' ', '\u00a0')
  ]
    .filter(Boolean)
    .join(' · ')
  const allTitle = t('host.edit.allAddresses', 'All addresses')
  const addTitle = t('host.edit.addAddress', 'Add address')
  const select = (address: string) => {
    const resolution = resolveHostEndpointEdit(host.endpoint, address, t)
    if (resolution.kind === 'invalid') {
      setInput(address)
    } else {
      onSelect(resolution.endpoint)
    }
  }
  const chevron = (open: boolean) => (
    <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={180}>
      <ChevronDown size={16} color={colors.textSecondary} />
    </DisclosureChevron>
  )
  const renderAddress = (item: HostAddress) => {
    const label = addressLabel(item.address)
    const detail =
      item.lastConnected === null
        ? t('host.edit.noRecord', 'No direct connection recorded')
        : t('host.edit.lastDirect', 'Last connected {{time}}', {
            time: date.format(item.lastConnected)
          })
    return (
      <View key={item.address} style={styles.row}>
        <View style={styles.option}>
          <ListRow
            title={label}
            wrapTitle
            subtitle={detail}
            accessibilityLabel={`${label}, ${detail}`}
            selected={selectedAddress === item.address}
            disabled={saving}
            onPress={() => {
              setShowAll(false)
              select(item.address)
            }}
          />
        </View>
        <NavBarButton
          icon={Pencil}
          iconColor={colors.textSecondary}
          accessibilityLabel={t('host.edit.editAddress', 'Edit {{address}}', { address: label })}
          onPress={() => setInput(host.endpoint.startsWith('wss://') ? item.address : label)}
          disabled={saving}
        />
        <NavBarButton
          icon={Pin}
          active={item.pinned}
          iconColor={item.pinned ? colors.accentBlue : colors.textMuted}
          accessibilityLabel={
            item.pinned
              ? t('host.edit.unpinAddress', 'Unpin {{address}}', { address: label })
              : t('host.edit.pinAddress', 'Pin {{address}}', { address: label })
          }
          onPress={() => onPin(item.address, !item.pinned)}
          disabled={saving}
        />
      </View>
    )
  }
  return (
    <>
      <SettingsSection first>
        {children}
        <ListRow
          key="address"
          title={title}
          subtitle={summary}
          subtitleLines={3}
          value={mode}
          expanded={expanded}
          accessibilityLabel={`${title}, ${mode}, ${summary}`}
          accessory={chevron(expanded)}
          onPress={() => {
            setExpanded(!expanded)
            setShowPins(false)
          }}
        />
      </SettingsSection>
      {expanded ? (
        <SettingsSection
          radioGroup
          footer={
            host.relay
              ? t(
                  'host.edit.relayFallback',
                  'Orca Relay can still connect if the direct address is unreachable.'
                )
              : undefined
          }
        >
          <ListRow
            key="auto"
            title={autoTitle}
            subtitle={autoHelp}
            accessibilityLabel={`${autoTitle}. ${autoHelp}`}
            subtitleLines={6}
            selected={automatic}
            disabled={saving}
            onPress={() => onSelect(null)}
          />
          {visiblePins.map(renderAddress)}
          {pinned.length > pinnedPreview.length ? (
            <ListRow
              key="pins"
              wrapTitle
              title={
                showPins
                  ? t('host.edit.hidePins', 'Show fewer pinned addresses')
                  : t('host.edit.showPins', 'Show all pinned addresses')
              }
              value={String(pinned.length)}
              expanded={showPins}
              accessory={chevron(showPins)}
              onPress={() => setShowPins(!showPins)}
            />
          ) : null}
          {recentPreview.map(renderAddress)}
          {pinnedPreview.length + recentPreview.length < all.length ? (
            <ListRow
              key="all"
              title={allTitle}
              value={String(all.length)}
              picker
              onPress={() => {
                setQuery('')
                setShowAll(true)
              }}
              disabled={saving}
            />
          ) : null}
          <ListRow
            key="add"
            title={addTitle}
            accent
            leading={<Plus color={colors.accentBlue} size={18} />}
            disabled={saving}
            onPress={() => setInput('')}
          />
        </SettingsSection>
      ) : null}
      <KeyedBottomDrawer
        sheet={input !== null ? 'edit' : showAll ? 'list' : null}
        sheetKey={() => 'address'}
        onClose={closeDrawer}
        dragContentToDismiss={false}
        contentScrollable={false}
      >
        {(sheet) =>
          sheet === 'list' ? (
            <>
              <SheetHeader
                title={allTitle}
                trailing={{ label: t('common.done', 'Done'), onPress: () => setShowAll(false) }}
              />
              {searchable ? (
                <MobileSearchField
                  value={query}
                  onChangeText={setQuery}
                  placeholder={t('host.edit.searchAddresses', 'Search addresses')}
                />
              ) : null}
              <FlatList
                keyboardShouldPersistTaps="handled"
                ListEmptyComponent={
                  <SettingsEmptyRow>{t('common.noMatch.title', 'No matches')}</SettingsEmptyRow>
                }
                style={styles.list}
                data={matches}
                ItemSeparatorComponent={AddressSeparator}
                keyExtractor={(item) => item.address}
                renderItem={({ item }) => renderAddress(item)}
                nestedScrollEnabled
                initialNumToRender={10}
                windowSize={5}
              />
            </>
          ) : (
            <TextInputSheetContent
              title={title}
              value={input ?? ''}
              onChangeText={setInput}
              placeholder="192.168.1.10:6768"
              keyboardType="url"
              error={input?.trim() && edit?.kind === 'invalid' ? edit.error : null}
              message={
                edit?.kind === 'changed'
                  ? t('host.edit.connectionPreview', 'Connects to {{endpoint}}', {
                      endpoint: addressLabel(directAddress(edit.endpoint) ?? edit.endpoint)
                    })
                  : undefined
              }
              submitBlocked={edit?.kind === 'invalid'}
              submitLabel={t('common.done', 'Done')}
              onCancel={() => setInput(null)}
              onSubmit={() => {
                if (edit && edit.kind !== 'invalid') {
                  onSelect(edit.endpoint)
                  closeDrawer()
                }
              }}
            />
          )
        }
      </KeyedBottomDrawer>
    </>
  )
}

function AddressSeparator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.separator} />
}

const stylesSheet = themedStyleSheet((colors) => ({
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator,
    marginLeft: spacing.lg
  },
  option: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', paddingRight: spacing.sm },
  list: {
    marginTop: spacing.sm,
    maxHeight: 460,
    flexGrow: 0,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  }
}))
