/** Cards in a column with the Activity rail through their avatars, as an item's Activity draws them. */
export function InboxList({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="@container/item-activity relative flex flex-col before:absolute before:inset-y-2.5 before:left-[21.5px] before:w-px before:bg-foreground/12">
      {children}
    </div>
  )
}
