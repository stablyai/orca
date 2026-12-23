import { PageBackButton } from '../../ui/page-back-button'

export { PageBackButton as SettingsBackButton }

export function SettingsSubpageHeading({
  title,
  ...back
}: React.ComponentProps<typeof PageBackButton> & { title: string }): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <PageBackButton {...back} />
      <h2 className="min-w-0 text-2xl font-semibold leading-tight wrap-anywhere">{title}</h2>
    </div>
  )
}
