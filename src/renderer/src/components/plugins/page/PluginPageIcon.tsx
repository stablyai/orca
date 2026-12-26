import type { PluginHostImage } from '../../../../../shared/plugins/images/plugin-image-url'
import type { PluginListEntry } from '../list/plugin-list-entries'
import { PluginRowArt } from '../list/PluginRowArt'
import { PluginImage } from '../presentation/PluginImage'

/** The header's app-icon tile: the plugin's verified icon, else what kind of plugin it is. */
export function PluginPageIcon({
  entry,
  icon
}: {
  entry: PluginListEntry
  icon: PluginHostImage | undefined
}): React.JSX.Element {
  const art = <PluginRowArt entry={entry} size="page" />
  if (!icon) {
    return art
  }
  return (
    <div className="relative size-16 shrink-0 overflow-hidden rounded-2xl">
      <PluginImage
        image={icon}
        className="size-16 rounded-2xl border border-border/60 bg-muted"
        fallback={art}
      />
    </div>
  )
}
