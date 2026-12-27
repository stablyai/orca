/** The hint Qoder shows while its input box is empty, as a lowercase regex source. */
export const QODER_EMPTY_BUFFER_HINT =
  '(?:\\? for shortcuts|press tab twice for more|\\u6309 \\? \\u67e5\\u770b\\u5feb\\u6377\\u952e|\\u8fde\\u7eed\\u6309\\u4e24\\u6b21 tab \\u67e5\\u770b\\u66f4\\u591a)'

// Qoder's first paint moves the cursor between words instead of printing spaces.
const WORD_GAP = '(?: |\\x1b\\[\\d+G)'

/** Qoder's input box: its placeholder in every language, or the hint where vim mode replaces the placeholder. */
export const QODER_COMPOSER_READY = new RegExp(
  `@path/to/file|${QODER_EMPTY_BUFFER_HINT.replaceAll(' ', WORD_GAP)}`,
  'i'
)
