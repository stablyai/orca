/** One item of a list under `useWorkerDockListMotion`, whose height can open as it arrives. */
export function WorkerDockGrow({
  as: Element = 'div',
  children,
  ...props
}: {
  as?: 'div' | 'li'
  children: React.ReactNode
} & Omit<React.HTMLAttributes<HTMLElement>, 'className'>): React.JSX.Element {
  return (
    <Element {...props} data-worker-dock-grow="" className="grid grid-rows-[1fr]">
      <div className="relative min-h-0 min-w-0 overflow-clip">{children}</div>
    </Element>
  )
}
