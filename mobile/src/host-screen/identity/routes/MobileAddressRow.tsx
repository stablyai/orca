import {
  directRouteCopy,
  directRouteStatus
} from '../../../../../src/shared/remote-runtime/routes/direct-route-copy'
import type { RouteCommand } from '../../../../../src/shared/remote-runtime/routes/route-commands'
import type {
  RouteEdit,
  RouteRow,
  RouteSnapshot
} from '../../../../../src/shared/remote-runtime/routes/route-preferences'
import { ListRow } from '../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { SettingsSection } from '../../../settings/settings-screen-frame'

type RowProps = { row: RouteRow; snapshot: RouteSnapshot; disabled: boolean }

export function MobileAddressRow({
  row,
  snapshot,
  disabled,
  onPress
}: RowProps & { onPress: () => void }) {
  const copy = directRouteCopy(useMobileTranslation())
  const index = snapshot.routes.indexOf(row)
  const state = directRouteStatus(copy, row, snapshot)
  const summary = [
    snapshot.activeId === row.id ? copy.active : null,
    snapshot.pinnedId === row.id ? copy.pinned : !snapshot.pinnedId && !index ? copy.first : null,
    state,
    copy[row.network],
    copy[row.source],
    row.stale ? copy.stale : null
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <ListRow
      title={row.address}
      subtitle={summary}
      accessibilityLabel={[index + 1, row.address, summary].join(', ')}
      marker={String(index + 1)}
      disabled={disabled}
      emphasis="content"
      onPress={onPress}
      navigates
    />
  )
}

export function MobileAddressActions({
  row,
  snapshot,
  disabled,
  run,
  change,
  onEdit,
  onRemove
}: RowProps & {
  run: (command: RouteCommand) => void
  change: (edit: RouteEdit) => void
  onEdit: () => void
  onRemove: () => void
}) {
  const copy = directRouteCopy(useMobileTranslation())
  const pinned = snapshot.pinnedId === row.id
  const index = snapshot.routes.indexOf(row)
  const move = (delta: number): void => {
    const ids = snapshot.routes.map((r) => r.id)
    ids.splice(index, 1)
    ids.splice(index + delta, 0, row.id)
    change({ kind: 'reorder', ids })
  }
  return (
    <>
      <SettingsSection first>
        <ListRow key="address" title={row.address} wrapTitle subtitle={copy[row.source]} />
        <ListRow
          key="connect"
          title={copy.connect}
          accent
          disabled={disabled || row.id === snapshot.activeId || (!!snapshot.pinnedId && !pinned)}
          onPress={() => run({ kind: 'connectVia', id: row.id })}
        />
        <ListRow
          key="pin"
          title={pinned ? copy.auto : copy.pin}
          disabled={disabled}
          onPress={() => change({ kind: 'pin', id: pinned ? null : row.id })}
        />
        <ListRow
          key="test"
          title={copy.test}
          disabled={disabled}
          onPress={() => run({ kind: 'testRoute', id: row.id })}
        />
      </SettingsSection>
      <SettingsSection>
        <ListRow
          key="up"
          title={copy.moveUp}
          disabled={disabled || index === 0}
          onPress={() => move(-1)}
        />
        <ListRow
          key="down"
          title={copy.moveDown}
          disabled={disabled || index === snapshot.routes.length - 1}
          onPress={() => move(1)}
        />
        <ListRow key="edit" title={copy.edit} disabled={disabled} onPress={onEdit} navigates />
        <ListRow
          key="remove"
          title={copy.remove}
          disabled={disabled || snapshot.routes.length === 1}
          destructive
          onPress={onRemove}
        />
      </SettingsSection>
    </>
  )
}
