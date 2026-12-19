import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { ExpandableMarkdownImage } from '../../../comment-markdown/MarkdownImageLightbox'
import { useJiraImageSrc } from '../use-jira-image-src'

type JiraAttachmentImageProps = {
  target: RuntimeClientTarget
  reference: string
  alt?: string
  compact: boolean
}

export function JiraAttachmentImage(props: JiraAttachmentImageProps): React.JSX.Element {
  const owner = props.target.kind === 'environment' ? props.target.environmentId : 'local'
  return <ResolvedJiraAttachmentImage key={`${owner}:${props.reference}`} {...props} />
}

function ResolvedJiraAttachmentImage({
  target,
  reference,
  alt,
  compact
}: JiraAttachmentImageProps): React.JSX.Element {
  const t = useTranslate()
  const { src, failed, markFailed, generation } = useJiraImageSrc(target, reference, 'attachment')
  if (!src || failed) {
    return <span>{alt || t('auto.components.sidebar.MarkdownImageLightbox.image', 'Image')}</span>
  }
  return (
    <ExpandableMarkdownImage
      key={generation}
      src={src}
      onError={markFailed}
      alt={alt}
      triggerClassName={compact ? 'my-1' : undefined}
      className={
        compact
          ? 'max-h-32 max-w-full rounded-sm object-contain outline outline-1 outline-border/70'
          : 'max-h-96 max-w-full rounded-md object-contain outline outline-1 outline-border/70'
      }
    />
  )
}
