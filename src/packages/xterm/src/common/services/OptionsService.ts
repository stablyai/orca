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

// Flipped to true in typed-source.mjs for Bun AOT to avoid Object.defineProperty/bind overhead.
const USE_STATIC_OPTIONS = false;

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

function setKnownOption(target: Partial<ITerminalOptions>, key: string, value: any): boolean {
  switch (key) {
    case 'cols': target.cols = value; return true;
    case 'rows': target.rows = value; return true;
    case 'showCursorImmediately': target.showCursorImmediately = value; return true;
    case 'cursorBlink': target.cursorBlink = value; return true;
    case 'blinkIntervalDuration': target.blinkIntervalDuration = value; return true;
    case 'cursorStyle': target.cursorStyle = value; return true;
    case 'cursorWidth': target.cursorWidth = value; return true;
    case 'cursorInactiveStyle': target.cursorInactiveStyle = value; return true;
    case 'drawBoldTextInBrightColors': target.drawBoldTextInBrightColors = value; return true;
    case 'documentOverride': target.documentOverride = value; return true;
    case 'fastScrollSensitivity': target.fastScrollSensitivity = value; return true;
    case 'fontFamily': target.fontFamily = value; return true;
    case 'fontSize': target.fontSize = value; return true;
    case 'fontWeight': target.fontWeight = value; return true;
    case 'fontWeightBold': target.fontWeightBold = value; return true;
    case 'ignoreBracketedPasteMode': target.ignoreBracketedPasteMode = value; return true;
    case 'lineHeight': target.lineHeight = value; return true;
    case 'letterSpacing': target.letterSpacing = value; return true;
    case 'linkHandler': target.linkHandler = value; return true;
    case 'logLevel': target.logLevel = value; return true;
    case 'logger': target.logger = value; return true;
    case 'scrollback': target.scrollback = value; return true;
    case 'scrollbar': target.scrollbar = value; return true;
    case 'scrollOnEraseInDisplay': target.scrollOnEraseInDisplay = value; return true;
    case 'scrollOnUserInput': target.scrollOnUserInput = value; return true;
    case 'scrollSensitivity': target.scrollSensitivity = value; return true;
    case 'screenReaderMode': target.screenReaderMode = value; return true;
    case 'smoothScrollDuration': target.smoothScrollDuration = value; return true;
    case 'macOptionIsMeta': target.macOptionIsMeta = value; return true;
    case 'macOptionClickForcesSelection': target.macOptionClickForcesSelection = value; return true;
    case 'minimumContrastRatio': target.minimumContrastRatio = value; return true;
    case 'mouseEventsRequireAlt': target.mouseEventsRequireAlt = value; return true;
    case 'disableStdin': target.disableStdin = value; return true;
    case 'allowProposedApi': target.allowProposedApi = value; return true;
    case 'allowTransparency': target.allowTransparency = value; return true;
    case 'tabStopWidth': target.tabStopWidth = value; return true;
    case 'theme': target.theme = value; return true;
    case 'reflowCursorLine': target.reflowCursorLine = value; return true;
    case 'rescaleOverlappingGlyphs': target.rescaleOverlappingGlyphs = value; return true;
    case 'rightClickSelectsWord': target.rightClickSelectsWord = value; return true;
    case 'windowOptions': target.windowOptions = value; return true;
    case 'windowsPty': target.windowsPty = value; return true;
    case 'wordSeparator': target.wordSeparator = value; return true;
    case 'altClickMovesCursor': target.altClickMovesCursor = value; return true;
    case 'convertEol': target.convertEol = value; return true;
    case 'termName': target.termName = value; return true;
    case 'quirks': target.quirks = value; return true;
    case 'vtExtensions': target.vtExtensions = value; return true;
    default: return false;
  }
}

function getKnownOption(target: Required<ITerminalOptions>, key: string): any {
  switch (key) {
    case 'cols': return target.cols;
    case 'rows': return target.rows;
    case 'showCursorImmediately': return target.showCursorImmediately;
    case 'cursorBlink': return target.cursorBlink;
    case 'blinkIntervalDuration': return target.blinkIntervalDuration;
    case 'cursorStyle': return target.cursorStyle;
    case 'cursorWidth': return target.cursorWidth;
    case 'cursorInactiveStyle': return target.cursorInactiveStyle;
    case 'drawBoldTextInBrightColors': return target.drawBoldTextInBrightColors;
    case 'documentOverride': return target.documentOverride;
    case 'fastScrollSensitivity': return target.fastScrollSensitivity;
    case 'fontFamily': return target.fontFamily;
    case 'fontSize': return target.fontSize;
    case 'fontWeight': return target.fontWeight;
    case 'fontWeightBold': return target.fontWeightBold;
    case 'ignoreBracketedPasteMode': return target.ignoreBracketedPasteMode;
    case 'lineHeight': return target.lineHeight;
    case 'letterSpacing': return target.letterSpacing;
    case 'linkHandler': return target.linkHandler;
    case 'logLevel': return target.logLevel;
    case 'logger': return target.logger;
    case 'scrollback': return target.scrollback;
    case 'scrollbar': return target.scrollbar;
    case 'scrollOnEraseInDisplay': return target.scrollOnEraseInDisplay;
    case 'scrollOnUserInput': return target.scrollOnUserInput;
    case 'scrollSensitivity': return target.scrollSensitivity;
    case 'screenReaderMode': return target.screenReaderMode;
    case 'smoothScrollDuration': return target.smoothScrollDuration;
    case 'macOptionIsMeta': return target.macOptionIsMeta;
    case 'macOptionClickForcesSelection': return target.macOptionClickForcesSelection;
    case 'minimumContrastRatio': return target.minimumContrastRatio;
    case 'mouseEventsRequireAlt': return target.mouseEventsRequireAlt;
    case 'disableStdin': return target.disableStdin;
    case 'allowProposedApi': return target.allowProposedApi;
    case 'allowTransparency': return target.allowTransparency;
    case 'tabStopWidth': return target.tabStopWidth;
    case 'theme': return target.theme;
    case 'reflowCursorLine': return target.reflowCursorLine;
    case 'rescaleOverlappingGlyphs': return target.rescaleOverlappingGlyphs;
    case 'rightClickSelectsWord': return target.rightClickSelectsWord;
    case 'windowOptions': return target.windowOptions;
    case 'windowsPty': return target.windowsPty;
    case 'wordSeparator': return target.wordSeparator;
    case 'altClickMovesCursor': return target.altClickMovesCursor;
    case 'convertEol': return target.convertEol;
    case 'termName': return target.termName;
    case 'quirks': return target.quirks;
    case 'vtExtensions': return target.vtExtensions;
    default: return undefined;
  }
}

export function applyTerminalOptions(target: Partial<ITerminalOptions>, options: Partial<ITerminalOptions>): void {
  for (const key in options) {
    if (!setKnownOption(target, key, options[key])) {
      target[key] = options[key];
    }
  }
}

const OPTION_KEYS = Object.keys(DEFAULT_OPTIONS);

const optionsViewHandler: ProxyHandler<any> = {
  ownKeys: view => [...OPTION_KEYS, ...Object.keys(view).filter(key => key !== '_core' && key !== '_service')],
  getOwnPropertyDescriptor: (view, key) => key in DEFAULT_OPTIONS
    ? { value: view[key], writable: true, enumerable: true, configurable: true }
    : Reflect.getOwnPropertyDescriptor(view, key),
  get: (view, key) => view[key],
  set: (view, key, value) => {
    view[key] = value;
    return true;
  }
};

/** Lets `Object.keys`, spread and `for..in` list the options, which prototype accessors alone do not. */
export function enumerableOptions(view: object): Required<ITerminalOptions> {
  return new Proxy(view, optionsViewHandler) as Required<ITerminalOptions>;
}

class StaticOptionsView {
  constructor(private readonly _service: OptionsService) {}
  get cols() { return this._service.rawOptions.cols; }
  set cols(v) { this._service.setOption('cols', v); }
  get rows() { return this._service.rawOptions.rows; }
  set rows(v) { this._service.setOption('rows', v); }
  get showCursorImmediately() { return this._service.rawOptions.showCursorImmediately; }
  set showCursorImmediately(v) { this._service.setOption('showCursorImmediately', v); }
  get cursorBlink() { return this._service.rawOptions.cursorBlink; }
  set cursorBlink(v) { this._service.setOption('cursorBlink', v); }
  get blinkIntervalDuration() { return this._service.rawOptions.blinkIntervalDuration; }
  set blinkIntervalDuration(v) { this._service.setOption('blinkIntervalDuration', v); }
  get cursorStyle() { return this._service.rawOptions.cursorStyle; }
  set cursorStyle(v) { this._service.setOption('cursorStyle', v); }
  get cursorWidth() { return this._service.rawOptions.cursorWidth; }
  set cursorWidth(v) { this._service.setOption('cursorWidth', v); }
  get cursorInactiveStyle() { return this._service.rawOptions.cursorInactiveStyle; }
  set cursorInactiveStyle(v) { this._service.setOption('cursorInactiveStyle', v); }
  get drawBoldTextInBrightColors() { return this._service.rawOptions.drawBoldTextInBrightColors; }
  set drawBoldTextInBrightColors(v) { this._service.setOption('drawBoldTextInBrightColors', v); }
  get documentOverride() { return this._service.rawOptions.documentOverride; }
  set documentOverride(v) { this._service.setOption('documentOverride', v); }
  get fastScrollSensitivity() { return this._service.rawOptions.fastScrollSensitivity; }
  set fastScrollSensitivity(v) { this._service.setOption('fastScrollSensitivity', v); }
  get fontFamily() { return this._service.rawOptions.fontFamily; }
  set fontFamily(v) { this._service.setOption('fontFamily', v); }
  get fontSize() { return this._service.rawOptions.fontSize; }
  set fontSize(v) { this._service.setOption('fontSize', v); }
  get fontWeight() { return this._service.rawOptions.fontWeight; }
  set fontWeight(v) { this._service.setOption('fontWeight', v); }
  get fontWeightBold() { return this._service.rawOptions.fontWeightBold; }
  set fontWeightBold(v) { this._service.setOption('fontWeightBold', v); }
  get ignoreBracketedPasteMode() { return this._service.rawOptions.ignoreBracketedPasteMode; }
  set ignoreBracketedPasteMode(v) { this._service.setOption('ignoreBracketedPasteMode', v); }
  get lineHeight() { return this._service.rawOptions.lineHeight; }
  set lineHeight(v) { this._service.setOption('lineHeight', v); }
  get letterSpacing() { return this._service.rawOptions.letterSpacing; }
  set letterSpacing(v) { this._service.setOption('letterSpacing', v); }
  get linkHandler() { return this._service.rawOptions.linkHandler; }
  set linkHandler(v) { this._service.setOption('linkHandler', v); }
  get logLevel() { return this._service.rawOptions.logLevel; }
  set logLevel(v) { this._service.setOption('logLevel', v); }
  get logger() { return this._service.rawOptions.logger; }
  set logger(v) { this._service.setOption('logger', v); }
  get scrollback() { return this._service.rawOptions.scrollback; }
  set scrollback(v) { this._service.setOption('scrollback', v); }
  get scrollbar() { return this._service.rawOptions.scrollbar; }
  set scrollbar(v) { this._service.setOption('scrollbar', v); }
  get scrollOnEraseInDisplay() { return this._service.rawOptions.scrollOnEraseInDisplay; }
  set scrollOnEraseInDisplay(v) { this._service.setOption('scrollOnEraseInDisplay', v); }
  get scrollOnUserInput() { return this._service.rawOptions.scrollOnUserInput; }
  set scrollOnUserInput(v) { this._service.setOption('scrollOnUserInput', v); }
  get scrollSensitivity() { return this._service.rawOptions.scrollSensitivity; }
  set scrollSensitivity(v) { this._service.setOption('scrollSensitivity', v); }
  get screenReaderMode() { return this._service.rawOptions.screenReaderMode; }
  set screenReaderMode(v) { this._service.setOption('screenReaderMode', v); }
  get smoothScrollDuration() { return this._service.rawOptions.smoothScrollDuration; }
  set smoothScrollDuration(v) { this._service.setOption('smoothScrollDuration', v); }
  get macOptionIsMeta() { return this._service.rawOptions.macOptionIsMeta; }
  set macOptionIsMeta(v) { this._service.setOption('macOptionIsMeta', v); }
  get macOptionClickForcesSelection() { return this._service.rawOptions.macOptionClickForcesSelection; }
  set macOptionClickForcesSelection(v) { this._service.setOption('macOptionClickForcesSelection', v); }
  get minimumContrastRatio() { return this._service.rawOptions.minimumContrastRatio; }
  set minimumContrastRatio(v) { this._service.setOption('minimumContrastRatio', v); }
  get mouseEventsRequireAlt() { return this._service.rawOptions.mouseEventsRequireAlt; }
  set mouseEventsRequireAlt(v) { this._service.setOption('mouseEventsRequireAlt', v); }
  get disableStdin() { return this._service.rawOptions.disableStdin; }
  set disableStdin(v) { this._service.setOption('disableStdin', v); }
  get allowProposedApi() { return this._service.rawOptions.allowProposedApi; }
  set allowProposedApi(v) { this._service.setOption('allowProposedApi', v); }
  get allowTransparency() { return this._service.rawOptions.allowTransparency; }
  set allowTransparency(v) { this._service.setOption('allowTransparency', v); }
  get tabStopWidth() { return this._service.rawOptions.tabStopWidth; }
  set tabStopWidth(v) { this._service.setOption('tabStopWidth', v); }
  get theme() { return this._service.rawOptions.theme; }
  set theme(v) { this._service.setOption('theme', v); }
  get reflowCursorLine() { return this._service.rawOptions.reflowCursorLine; }
  set reflowCursorLine(v) { this._service.setOption('reflowCursorLine', v); }
  get rescaleOverlappingGlyphs() { return this._service.rawOptions.rescaleOverlappingGlyphs; }
  set rescaleOverlappingGlyphs(v) { this._service.setOption('rescaleOverlappingGlyphs', v); }
  get rightClickSelectsWord() { return this._service.rawOptions.rightClickSelectsWord; }
  set rightClickSelectsWord(v) { this._service.setOption('rightClickSelectsWord', v); }
  get windowOptions() { return this._service.rawOptions.windowOptions; }
  set windowOptions(v) { this._service.setOption('windowOptions', v); }
  get windowsPty() { return this._service.rawOptions.windowsPty; }
  set windowsPty(v) { this._service.setOption('windowsPty', v); }
  get wordSeparator() { return this._service.rawOptions.wordSeparator; }
  set wordSeparator(v) { this._service.setOption('wordSeparator', v); }
  get altClickMovesCursor() { return this._service.rawOptions.altClickMovesCursor; }
  set altClickMovesCursor(v) { this._service.setOption('altClickMovesCursor', v); }
  get convertEol() { return this._service.rawOptions.convertEol; }
  set convertEol(v) { this._service.setOption('convertEol', v); }
  get termName() { return this._service.rawOptions.termName; }
  set termName(v) { this._service.setOption('termName', v); }
  get quirks() { return this._service.rawOptions.quirks; }
  set quirks(v) { this._service.setOption('quirks', v); }
  get vtExtensions() { return this._service.rawOptions.vtExtensions; }
  set vtExtensions(v) { this._service.setOption('vtExtensions', v); }
}

export class OptionsService extends Disposable implements IOptionsService {
  public serviceBrand: any;

  public readonly rawOptions: Required<ITerminalOptions>;
  public options: Required<ITerminalOptions>;

  private readonly _onOptionChange = this._register(new Emitter<keyof ITerminalOptions>());
  public readonly onOptionChange = this._onOptionChange.event;

  constructor(options: Partial<ITerminalOptions>) {
    super();
    // set the default value of each option
    const defaultOptions = createDefaultOptions();
    for (const key in options) {
      if (key in DEFAULT_OPTIONS) {
        try {
          const newValue = options[key];
          setKnownOption(defaultOptions, key, this._sanitizeAndValidateOption(key, newValue));
        } catch (e) {
          console.error(e);
        }
      }
    }

    // set up getters and setters for each option
    this.rawOptions = defaultOptions;
    if (USE_STATIC_OPTIONS) {
      this.options = enumerableOptions(new StaticOptionsView(this));
    } else {
      this.options = createDefaultOptions();
      const getter = (propName: string): any => {
        if (!(propName in DEFAULT_OPTIONS)) {
          throw new Error(`No option with key "${propName}"`);
        }
        return getKnownOption(this.rawOptions, propName);
      };
      const setter = (propName: string, value: any): void => {
        this.setOption(propName, value);
      };
      for (const propName in this.rawOptions) {
        Object.defineProperty(this.options, propName, {
          get: getter.bind(this, propName),
          set: setter.bind(this, propName)
        });
      }
    }

    // Clear out options that could link outside xterm.js as they could easily cause an embedder
    // memory leak
    this._register(toDisposable(() => {
      this.rawOptions.linkHandler = null;
      this.rawOptions.documentOverride = null;
    }));
  }

  // eslint-disable-next-line @typescript-eslint/naming-convention
  public onSpecificOptionChange<T extends keyof ITerminalOptions>(key: T, listener: (value: ITerminalOptions[T]) => any): IDisposable {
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

  public setOption(propName: string, value: any): void {
    if (!(propName in DEFAULT_OPTIONS)) {
      throw new Error(`No option with key "${propName}"`);
    }
    value = this._sanitizeAndValidateOption(propName, value);
    // Don't fire an option change event if they didn't change
    if (getKnownOption(this.rawOptions, propName) !== value) {
      setKnownOption(this.rawOptions, propName, value);
      this._onOptionChange.fire(propName);
    }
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
