// The `/mcp` tray, docked on the composer like the other tabs. Paper says nothing about it; it is
// drawn in Paper tokens. A row's name starts after the 12 inset, the 10 mark and an 8 gap.
export const MCP_CLASS = {
  header: 'min-h-9 flex-row items-center gap-2 pr-1 pl-3',
  list: 'border-t-[0.5px] border-separator',
  footer: 'mt-1 min-h-10 flex-row items-center gap-1 border-t-[0.5px] border-separator px-3',
  groupLabel: 'px-3 pt-2',
  notice: 'flex-row items-center gap-2 border-t-[0.5px] border-separator px-3 py-2',
  row: 'min-h-11 flex-row items-center gap-2 pr-2 pl-3',
  mark: 'w-2.5 items-center',
  // Lines under a row's name, on the name's edge (12 + 10 + 8).
  underName: '-mt-1 pr-3 pb-2 pl-7.5',
  pasteBox: 'gap-2 pr-2 pb-2 pl-7.5',
  pasteRow: 'flex-row items-center gap-2'
} as const
