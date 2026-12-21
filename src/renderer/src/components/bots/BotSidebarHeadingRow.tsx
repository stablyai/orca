import type { ComponentProps } from 'react'
import { BotFolderRow } from './BotFolderRow'
import { BotMachineRow } from './BotMachineRow'
import type { MachineRow } from './bot-sidebar-machines'

type FolderProps = ComponentProps<typeof BotFolderRow>

/** A row that heads other rows in the Bots list: a machine's section or a folder. */
export function BotSidebarHeadingRow({
  row,
  savedIds,
  ...folder
}: Omit<FolderProps, 'row' | 'filtered'> & {
  row: MachineRow | FolderProps['row']
  savedIds: ReadonlySet<string>
}) {
  if (row.kind === 'machine') {
    return <BotMachineRow row={row} />
  }
  // A folder with members on two machines heads each group; only its first part drags and reorders.
  const own = `folder:${row.folder.id}`
  return (
    <BotFolderRow
      {...folder}
      onPointerDown={row.id === own ? folder.onPointerDown : undefined}
      row={row.id === own ? row : { ...row, id: own }}
      filtered={row.folder.keys.some((key) => savedIds.has(key))}
    />
  )
}
