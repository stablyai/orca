import type { BotTemplate } from '../../../../../shared/bots/create/bot-templates'
import { BotMascotBitmapTile } from '../avatars/BotMascotBitmapTile'

/** The mascot a bot made from the template starts with. Decorative: the name always sits beside it. */
export function BotTemplateMascot({
  template,
  className = 'size-8 rounded-lg'
}: {
  template: Pick<BotTemplate, 'mascot'>
  className?: string
}): React.JSX.Element {
  return <BotMascotBitmapTile id={template.mascot} color={null} className={className} />
}
