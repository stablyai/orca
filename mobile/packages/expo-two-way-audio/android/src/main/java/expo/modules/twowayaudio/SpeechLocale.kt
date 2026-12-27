package expo.modules.twowayaudio

import android.icu.util.ULocale
import java.util.Locale

// Locales to ask the recognizer about, best first. Recognizers key on language-region ("en-US") and
// report every tag with Unicode extensions unavailable, which Android adds for regional preferences
// such as the temperature unit (en-US-u-mu-celsius).
internal fun speechLocaleCandidates(requested: String, system: Locale): List<Locale> {
  val tag = requested.trim()
  val base = (if (tag.isEmpty() || tag == "auto") system else Locale.forLanguageTag(tag))
    .stripExtensions()
  if (base.language.isEmpty()) return emptyList()
  if (base.country.isEmpty()) {
    val likely = ULocale.addLikelySubtags(ULocale.forLocale(base))
    if (likely.country.isEmpty()) return listOf(base)
    val regional = Locale.Builder()
      .setLanguage(base.language)
      // Chinese needs its script to tell Simplified from Traditional; other languages are keyed without it.
      .setScript(if (base.language == "zh") likely.script else base.script)
      .setRegion(likely.country)
      .build()
    return listOf(regional, base)
  }

  val script = effectiveScript(base)
  val bare = Locale.Builder().setLanguage(base.language).setScript(script).build()
  val candidates = linkedSetOf(base)

  fun addIfMatching(locale: Locale) {
    if (locale.language != base.language || locale.country.isEmpty()) return
    if (script.isNotEmpty() && effectiveScript(locale) != script) return
    candidates.add(
      Locale.Builder().setLanguage(base.language).setScript(script).setRegion(locale.country).build()
    )
  }

  // The phone's own regional variant, then the likely one, before the bare language; engines decide support.
  addIfMatching(system.stripExtensions())

  val likely = ULocale.addLikelySubtags(ULocale.forLocale(bare))
  if (likely.country.isNotEmpty()) {
    candidates.add(
      Locale.Builder()
        .setLanguage(base.language)
        .setScript(if (base.language == "zh") likely.script else script)
        .setRegion(likely.country)
        .build()
    )
  }
  candidates.add(bare)
  return candidates.toList()
}

internal fun sameLanguageAndScript(locale: Locale, other: Locale) =
  locale.language == other.language && effectiveScript(locale) == effectiveScript(other)

internal fun effectiveScript(locale: Locale): String =
  if (locale.language == "zh" && locale.script.isEmpty()) {
    ULocale.addLikelySubtags(ULocale.forLocale(locale)).script
  } else {
    locale.script
  }
