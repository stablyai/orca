import { cn } from '@/lib/class-names'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import './create-hosted-review-field-skeleton.css'

const DESCRIPTION_BAR_WIDTHS = ['92%', '78%', '85%', '40%']

// Overlays a locked field with its input's border and padding so bars start at the text inset.
// The title variant sits over the first h-8 field of its positioned parent.
export function CreateHostedReviewFieldSkeleton({
  variant
}: {
  variant: 'title' | 'description'
}): React.JSX.Element {
  return (
    <div
      ref={observeOffscreenAnimation}
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 flex rounded-md border border-transparent px-2',
        variant === 'title' ? 'h-8 items-center' : 'bottom-0 flex-col gap-[9px] pt-2.5'
      )}
    >
      {variant === 'title' ? (
        <div data-composer-field-skeleton-bar className="h-[9px] w-[62%]" />
      ) : (
        DESCRIPTION_BAR_WIDTHS.map((width) => (
          <div key={width} data-composer-field-skeleton-bar className="h-2" style={{ width }} />
        ))
      )}
    </div>
  )
}
