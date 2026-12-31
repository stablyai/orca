import { radii, spacing, type, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'

export const PROGRESS_DOT = { size: 7, activeWidth: 22, gap: 7 } as const

export const mobileOnboardingStylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  bar: {
    minHeight: 52,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.sm
  },
  // The chevron's edge, not its button's, on the page margin.
  back: {
    position: 'absolute',
    left: spacing.sm
  },
  brandName: {
    color: colors.textPrimary,
    fontSize: 17,
    fontWeight: '700'
  },
  progress: {
    position: 'absolute',
    left: '50%',
    height: PROGRESS_DOT.size
  },
  progressDot: {
    position: 'absolute',
    width: PROGRESS_DOT.size,
    height: PROGRESS_DOT.size,
    borderRadius: radii.pill,
    backgroundColor: colors.borderSubtle
  },
  progressDotActive: {
    width: PROGRESS_DOT.activeWidth,
    backgroundColor: colors.textPrimary
  },
  carouselViewport: {
    flex: 1,
    overflow: 'hidden'
  },
  carouselTrack: {
    height: '100%',
    flexDirection: 'row'
  },
  page: {
    height: '100%'
  },
  // Allow landscape/accessibility scrolling because Back and swipe-to-skip are disabled.
  pageContent: {
    flexGrow: 1,
    paddingHorizontal: spacing.lg
  },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: spacing.lg,
    paddingBottom: spacing.md
  },
  notificationContent: {
    justifyContent: 'flex-start',
    paddingTop: spacing.xl
  },
  iconSurface: {
    width: 64,
    height: 64,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgRaised,
    marginBottom: spacing.xl
  },
  title: {
    ...type.pageTitle,
    maxWidth: 420,
    color: colors.textPrimary,
    textAlign: 'center'
  },
  body: {
    maxWidth: 420,
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    lineHeight: 21,
    textAlign: 'center',
    marginTop: spacing.md
  },
  footer: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    gap: spacing.sm,
    paddingBottom: spacing.lg
  },
  notice: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    lineHeight: 18,
    textAlign: 'center'
  },
  error: {
    color: colors.statusRed,
    fontSize: typography.metaSize,
    lineHeight: 18,
    textAlign: 'center'
  }
}))
