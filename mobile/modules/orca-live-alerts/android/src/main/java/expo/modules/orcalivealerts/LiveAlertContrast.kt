package expo.modules.orcalivealerts

/**
 * Colour math for the progress segment. ColorOS 17 renders segments in an older in-shade view
 * that greys out low-contrast colours, so a segment must clear 3:1 against the shade background.
 * Deliberately free of android.* so the guard is testable on a plain JVM.
 */
internal object LiveAlertContrast {
  /** WCAG 2.1 non-text contrast for a graphical object that carries meaning. */
  const val MIN_SEGMENT_CONTRAST = 3.0

  // The shade's own surface, as SystemUI paints it. Used as the background to measure against.
  private const val LIGHT_SHADE = 0xFFF2F2F7.toInt()
  private const val DARK_SHADE = 0xFF1C1C1E.toInt()

  // Indigo reads as Orca's accent; the deeper and lighter pairs are the per-shade fallbacks.
  private const val ACCENT = 0xFF6366F1.toInt()
  private const val ACCENT_ON_LIGHT = 0xFF4338CA.toInt()
  private const val ACCENT_ON_DARK = 0xFFA5B4FC.toInt()

  fun shadeBackground(darkMode: Boolean): Int = if (darkMode) DARK_SHADE else LIGHT_SHADE

  /** WCAG contrast ratio between two opaque colours, from 1.0 to 21.0. */
  fun contrastRatio(first: Int, second: Int): Double {
    val a = relativeLuminance(first)
    val b = relativeLuminance(second)
    val lighter = maxOf(a, b)
    val darker = minOf(a, b)
    return (lighter + 0.05) / (darker + 0.05)
  }

  fun relativeLuminance(color: Int): Double {
    val red = channel((color shr 16) and 0xFF)
    val green = channel((color shr 8) and 0xFF)
    val blue = channel(color and 0xFF)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }

  /** The accent when it clears the guard, else the high-contrast variant for that shade. */
  fun segmentColor(darkMode: Boolean): Int {
    val background = shadeBackground(darkMode)
    if (contrastRatio(ACCENT, background) >= MIN_SEGMENT_CONTRAST) {
      return ACCENT
    }
    return if (darkMode) ACCENT_ON_DARK else ACCENT_ON_LIGHT
  }

  private fun channel(value: Int): Double {
    val srgb = value / 255.0
    return if (srgb <= 0.03928) srgb / 12.92 else Math.pow((srgb + 0.055) / 1.055, 2.4)
  }
}
