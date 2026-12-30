/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { Disposable, toDisposable } from '../Lifecycle';
import { isMac } from '../Platform';
import { CursorStyle, IDisposable } from '../Types';
import { FontWeight, IOptionsService, ITerminalOptions } from './Services';
import { Emitter } from '../Event';

export const DEFAULT_OPTIONS: Readonly<Required<ITerminalOptions>> = {
  cols: 80,
  rows: 24,
  showCursorImmediately: false,
  cursorBlink: false,
  blinkIntervalDuration: 0,
  cursorStyle: 'block',
  cursorWidth: 1,
  cursorInactiveStyle: 'outline',
  drawBoldTextInBrightColors: true,
  documentOverride: null,
  fastScrollSensitivity: 5,
  fontFamily: 'monospace',
  fontSize: 15,
  fontWeight: 'normal',
  fontWeightBold: 'bold',
  ignoreBracketedPasteMode: false,
  lineHeight: 1.0,
  letterSpacing: 0,
  linkHandler: null,
  logLevel: 'info',
  logger: null,
  scrollback: 1000,
  scrollbar: { showScrollbar: true },
  scrollOnEraseInDisplay: false,
  scrollOnUserInput: true,
  scrollSensitivity: 1,
  screenReaderMode: false,
  smoothScrollDuration: 0,
  macOptionIsMeta: false,
  macOptionClickForcesSelection: false,
  minimumContrastRatio: 1,
  mouseEventsRequireAlt: false,
  disableStdin: false,
  allowProposedApi: false,
  allowTransparency: false,
  tabStopWidth: 8,
  theme: {},
  reflowCursorLine: false,
  rescaleOverlappingGlyphs: false,
  rightClickSelectsWord: isMac,
  windowOptions: {},
  windowsPty: {},
  wordSeparator: ' ()[]{}\',"`',
  altClickMovesCursor: true,
  convertEol: false,
  termName: 'xterm',
  quirks: {},
  vtExtensions: {}
};

const FONT_WEIGHT_OPTIONS: Extract<FontWeight, string>[] = ['normal', 'bold', '100', '200', '300', '400', '500', '600', '700', '800', '900'];

// Orca: build a fresh copy with static keys instead of object spread (`changed-shape` in Bun AOT).
function createDefaultOptions(): Required<ITerminalOptions> {
  return {
    cols: DEFAULT_OPTIONS.cols,
    rows: DEFAULT_OPTIONS.rows,
    showCursorImmediately: DEFAULT_OPTIONS.showCursorImmediately,
    cursorBlink: DEFAULT_OPTIONS.cursorBlink,
    blinkIntervalDuration: DEFAULT_OPTIONS.blinkIntervalDuration,
    cursorStyle: DEFAULT_OPTIONS.cursorStyle,
    cursorWidth: DEFAULT_OPTIONS.cursorWidth,
    cursorInactiveStyle: DEFAULT_OPTIONS.cursorInactiveStyle,
    drawBoldTextInBrightColors: DEFAULT_OPTIONS.drawBoldTextInBrightColors,
    documentOverride: DEFAULT_OPTIONS.documentOverride,
    fastScrollSensitivity: DEFAULT_OPTIONS.fastScrollSensitivity,
    fontFamily: DEFAULT_OPTIONS.fontFamily,
    fontSize: DEFAULT_OPTIONS.fontSize,
    fontWeight: DEFAULT_OPTIONS.fontWeight,
    fontWeightBold: DEFAULT_OPTIONS.fontWeightBold,
    ignoreBracketedPasteMode: DEFAULT_OPTIONS.ignoreBracketedPasteMode,
    lineHeight: DEFAULT_OPTIONS.lineHeight,
    letterSpacing: DEFAULT_OPTIONS.letterSpacing,
    linkHandler: DEFAULT_OPTIONS.linkHandler,
    logLevel: DEFAULT_OPTIONS.logLevel,
    logger: DEFAULT_OPTIONS.logger,
    scrollback: DEFAULT_OPTIONS.scrollback,
    scrollbar: DEFAULT_OPTIONS.scrollbar,
    scrollOnEraseInDisplay: DEFAULT_OPTIONS.scrollOnEraseInDisplay,
    scrollOnUserInput: DEFAULT_OPTIONS.scrollOnUserInput,
    scrollSensitivity: DEFAULT_OPTIONS.scrollSensitivity,
    screenReaderMode: DEFAULT_OPTIONS.screenReaderMode,
    smoothScrollDuration: DEFAULT_OPTIONS.smoothScrollDuration,
    macOptionIsMeta: DEFAULT_OPTIONS.macOptionIsMeta,
    macOptionClickForcesSelection: DEFAULT_OPTIONS.macOptionClickForcesSelection,
    minimumContrastRatio: DEFAULT_OPTIONS.minimumContrastRatio,
    mouseEventsRequireAlt: DEFAULT_OPTIONS.mouseEventsRequireAlt,
    disableStdin: DEFAULT_OPTIONS.disableStdin,
    allowProposedApi: DEFAULT_OPTIONS.allowProposedApi,
    allowTransparency: DEFAULT_OPTIONS.allowTransparency,
    tabStopWidth: DEFAULT_OPTIONS.tabStopWidth,
    theme: DEFAULT_OPTIONS.theme,
    reflowCursorLine: DEFAULT_OPTIONS.reflowCursorLine,
    rescaleOverlappingGlyphs: DEFAULT_OPTIONS.rescaleOverlappingGlyphs,
    rightClickSelectsWord: DEFAULT_OPTIONS.rightClickSelectsWord,
    windowOptions: DEFAULT_OPTIONS.windowOptions,
    windowsPty: DEFAULT_OPTIONS.windowsPty,
    wordSeparator: DEFAULT_OPTIONS.wordSeparator,
    altClickMovesCursor: DEFAULT_OPTIONS.altClickMovesCursor,
    convertEol: DEFAULT_OPTIONS.convertEol,
    termName: DEFAULT_OPTIONS.termName,
    quirks: DEFAULT_OPTIONS.quirks,
    vtExtensions: DEFAULT_OPTIONS.vtExtensions
  };
}

// Orca: strip ITerminalOptions's `[key: string]: any` index signature so option keys are checked at compile time.
type KnownTerminalOptionKey = keyof {
  [K in keyof ITerminalOptions as string extends K ? never : number extends K ? never : K]: unknown
};

// Orca: static accessor object literal avoids `Object.defineProperty` (which globally taints shapes
// in Bun AOT) and avoids per-option `.bind()` + descriptor allocations while keeping all 48 keys
// own, enumerable, and configurable.
function createTerminalOptionsView(
  service: OptionsService,
  enforceReadonly: boolean
): Required<ITerminalOptions> {
  const raw = service.rawOptions;
  return {
    get cols() { return raw.cols; },
    set cols(value) {
      if (enforceReadonly) {
        throw new Error('Option "cols" can only be set in the constructor');
      }
      service.setOption('cols', value);
    },
    get rows() { return raw.rows; },
    set rows(value) {
      if (enforceReadonly) {
        throw new Error('Option "rows" can only be set in the constructor');
      }
      service.setOption('rows', value);
    },
    get showCursorImmediately() { return raw.showCursorImmediately; },
    set showCursorImmediately(value) { service.setOption('showCursorImmediately', value); },
    get cursorBlink() { return raw.cursorBlink; },
    set cursorBlink(value) { service.setOption('cursorBlink', value); },
    get blinkIntervalDuration() { return raw.blinkIntervalDuration; },
    set blinkIntervalDuration(value) { service.setOption('blinkIntervalDuration', value); },
    get cursorStyle() { return raw.cursorStyle; },
    set cursorStyle(value) { service.setOption('cursorStyle', value); },
    get cursorWidth() { return raw.cursorWidth; },
    set cursorWidth(value) { service.setOption('cursorWidth', value); },
    get cursorInactiveStyle() { return raw.cursorInactiveStyle; },
    set cursorInactiveStyle(value) { service.setOption('cursorInactiveStyle', value); },
    get drawBoldTextInBrightColors() { return raw.drawBoldTextInBrightColors; },
    set drawBoldTextInBrightColors(value) { service.setOption('drawBoldTextInBrightColors', value); },
    get documentOverride() { return raw.documentOverride; },
    set documentOverride(value) { service.setOption('documentOverride', value); },
    get fastScrollSensitivity() { return raw.fastScrollSensitivity; },
    set fastScrollSensitivity(value) { service.setOption('fastScrollSensitivity', value); },
    get fontFamily() { return raw.fontFamily; },
    set fontFamily(value) { service.setOption('fontFamily', value); },
    get fontSize() { return raw.fontSize; },
    set fontSize(value) { service.setOption('fontSize', value); },
    get fontWeight() { return raw.fontWeight; },
    set fontWeight(value) { service.setOption('fontWeight', value); },
    get fontWeightBold() { return raw.fontWeightBold; },
    set fontWeightBold(value) { service.setOption('fontWeightBold', value); },
    get ignoreBracketedPasteMode() { return raw.ignoreBracketedPasteMode; },
    set ignoreBracketedPasteMode(value) { service.setOption('ignoreBracketedPasteMode', value); },
    get lineHeight() { return raw.lineHeight; },
    set lineHeight(value) { service.setOption('lineHeight', value); },
    get letterSpacing() { return raw.letterSpacing; },
    set letterSpacing(value) { service.setOption('letterSpacing', value); },
    get linkHandler() { return raw.linkHandler; },
    set linkHandler(value) { service.setOption('linkHandler', value); },
    get logLevel() { return raw.logLevel; },
    set logLevel(value) { service.setOption('logLevel', value); },
    get logger() { return raw.logger; },
    set logger(value) { service.setOption('logger', value); },
    get scrollback() { return raw.scrollback; },
    set scrollback(value) { service.setOption('scrollback', value); },
    get scrollbar() { return raw.scrollbar; },
    set scrollbar(value) { service.setOption('scrollbar', value); },
    get scrollOnEraseInDisplay() { return raw.scrollOnEraseInDisplay; },
    set scrollOnEraseInDisplay(value) { service.setOption('scrollOnEraseInDisplay', value); },
    get scrollOnUserInput() { return raw.scrollOnUserInput; },
    set scrollOnUserInput(value) { service.setOption('scrollOnUserInput', value); },
    get scrollSensitivity() { return raw.scrollSensitivity; },
    set scrollSensitivity(value) { service.setOption('scrollSensitivity', value); },
    get screenReaderMode() { return raw.screenReaderMode; },
    set screenReaderMode(value) { service.setOption('screenReaderMode', value); },
    get smoothScrollDuration() { return raw.smoothScrollDuration; },
    set smoothScrollDuration(value) { service.setOption('smoothScrollDuration', value); },
    get macOptionIsMeta() { return raw.macOptionIsMeta; },
    set macOptionIsMeta(value) { service.setOption('macOptionIsMeta', value); },
    get macOptionClickForcesSelection() { return raw.macOptionClickForcesSelection; },
    set macOptionClickForcesSelection(value) { service.setOption('macOptionClickForcesSelection', value); },
    get minimumContrastRatio() { return raw.minimumContrastRatio; },
    set minimumContrastRatio(value) { service.setOption('minimumContrastRatio', value); },
    get mouseEventsRequireAlt() { return raw.mouseEventsRequireAlt; },
    set mouseEventsRequireAlt(value) { service.setOption('mouseEventsRequireAlt', value); },
    get disableStdin() { return raw.disableStdin; },
    set disableStdin(value) { service.setOption('disableStdin', value); },
    get allowProposedApi() { return raw.allowProposedApi; },
    set allowProposedApi(value) { service.setOption('allowProposedApi', value); },
    get allowTransparency() { return raw.allowTransparency; },
    set allowTransparency(value) { service.setOption('allowTransparency', value); },
    get tabStopWidth() { return raw.tabStopWidth; },
    set tabStopWidth(value) { service.setOption('tabStopWidth', value); },
    get theme() { return raw.theme; },
    set theme(value) { service.setOption('theme', value); },
    get reflowCursorLine() { return raw.reflowCursorLine; },
    set reflowCursorLine(value) { service.setOption('reflowCursorLine', value); },
    get rescaleOverlappingGlyphs() { return raw.rescaleOverlappingGlyphs; },
    set rescaleOverlappingGlyphs(value) { service.setOption('rescaleOverlappingGlyphs', value); },
    get rightClickSelectsWord() { return raw.rightClickSelectsWord; },
    set rightClickSelectsWord(value) { service.setOption('rightClickSelectsWord', value); },
    get windowOptions() { return raw.windowOptions; },
    set windowOptions(value) { service.setOption('windowOptions', value); },
    get windowsPty() { return raw.windowsPty; },
    set windowsPty(value) { service.setOption('windowsPty', value); },
    get wordSeparator() { return raw.wordSeparator; },
    set wordSeparator(value) { service.setOption('wordSeparator', value); },
    get altClickMovesCursor() { return raw.altClickMovesCursor; },
    set altClickMovesCursor(value) { service.setOption('altClickMovesCursor', value); },
    get convertEol() { return raw.convertEol; },
    set convertEol(value) { service.setOption('convertEol', value); },
    get termName() { return raw.termName; },
    set termName(value) { service.setOption('termName', value); },
    get quirks() { return raw.quirks; },
    set quirks(value) { service.setOption('quirks', value); },
    get vtExtensions() { return raw.vtExtensions; },
    set vtExtensions(value) { service.setOption('vtExtensions', value); }
  };
}

export class OptionsService extends Disposable implements IOptionsService {
  public serviceBrand: any;

  public readonly rawOptions: Required<ITerminalOptions>;
  private _options: Required<ITerminalOptions> | undefined;

  private readonly _onOptionChange = this._register(new Emitter<keyof ITerminalOptions>());
  public readonly onOptionChange = this._onOptionChange.event;

  // Orca: lazily materialize the 48-accessor view so headless terminals that never touch `.options`
  // skip allocating 96 getter/setter closures.
  public get options(): Required<ITerminalOptions> {
    return (this._options ??= createTerminalOptionsView(this, false));
  }

  /** @internal Orca: public terminal facade that rejects post-construction `cols`/`rows` writes. */
  public createPublicOptionsView(): Required<ITerminalOptions> {
    return createTerminalOptionsView(this, true);
  }

  /** @internal Orca: validate, assign, and notify listeners for a single known option key. */
  public setOption<K extends KnownTerminalOptionKey>(propName: K, value: Required<ITerminalOptions>[K]): void {
    value = this._sanitizeAndValidateOption(propName, value);
    // Don't fire an option change event if they didn't change
    if (this.rawOptions[propName] !== value) {
      this.rawOptions[propName] = value;
      this._onOptionChange.fire(propName);
    }
  }

  constructor(options: Partial<ITerminalOptions>) {
    super();
    // set the default value of each option
    const defaultOptions = createDefaultOptions();
    for (const key in options) {
      if (key in defaultOptions) {
        try {
          const newValue = options[key];
          defaultOptions[key] = this._sanitizeAndValidateOption(key, newValue);
        } catch (e) {
          console.error(e);
        }
      }
    }

    this.rawOptions = defaultOptions;

    // Clear out options that could link outside xterm.js as they could easily cause an embedder
    // memory leak
    this._register(toDisposable(() => {
      this.rawOptions.linkHandler = null;
      this.rawOptions.documentOverride = null;
    }));
  }

  // eslint-disable-next-line @typescript-eslint/naming-convention
  public onSpecificOptionChange<T extends keyof ITerminalOptions>(key: T, listener: (value: Required<ITerminalOptions>[T]) => any): IDisposable {
    return this.onOptionChange(eventKey => {
      if (eventKey === key) {
        listener(this.rawOptions[key]);
      }
    });
  }

  // eslint-disable-next-line @typescript-eslint/naming-convention
  public onMultipleOptionChange(keys: (keyof ITerminalOptions)[], listener: () => any): IDisposable {
    return this.onOptionChange(eventKey => {
      if (keys.indexOf(eventKey) !== -1) {
        listener();
      }
    });
  }

  private _sanitizeAndValidateOption(key: string, value: any): any {
    switch (key) {
      case 'cursorStyle':
        if (!value) {
          value = DEFAULT_OPTIONS[key];
        }
        if (!isCursorStyle(value)) {
          throw new Error(`"${value}" is not a valid value for ${key}`);
        }
        break;
      case 'wordSeparator':
        if (!value) {
          value = DEFAULT_OPTIONS[key];
        }
        break;
      case 'fontWeight':
      case 'fontWeightBold':
        if (typeof value === 'number' && 1 <= value && value <= 1000) {
          // already valid numeric value
          break;
        }
        value = FONT_WEIGHT_OPTIONS.includes(value) ? value : DEFAULT_OPTIONS[key];
        break;
      case 'blinkIntervalDuration':
        value = Math.floor(value);
        if (value < 0) {
          throw new Error(`${key} cannot be less than 0, value: ${value}`);
        }
        break;
      case 'cursorWidth':
        value = Math.floor(value);
        // Fall through for bounds check
      case 'lineHeight':
      case 'tabStopWidth':
        if (value < 1) {
          throw new Error(`${key} cannot be less than 1, value: ${value}`);
        }
        break;
      case 'minimumContrastRatio':
        value = Math.max(1, Math.min(21, Math.round(value * 10) / 10));
        break;
      case 'scrollback':
        value = Math.min(value, 4294967295);
        if (value < 0) {
          throw new Error(`${key} cannot be less than 0, value: ${value}`);
        }
        break;
      case 'fastScrollSensitivity':
      case 'scrollSensitivity':
        if (value <= 0) {
          throw new Error(`${key} cannot be less than or equal to 0, value: ${value}`);
        }
        break;
      case 'rows':
      case 'cols':
        if (!value && value !== 0) {
          throw new Error(`${key} must be numeric, value: ${value}`);
        }
        break;
      case 'windowsPty':
        value = value ?? {};
        break;
    }
    return value;
  }
}

function isCursorStyle(value: unknown): value is CursorStyle {
  return value === 'block' || value === 'underline' || value === 'bar';
}
