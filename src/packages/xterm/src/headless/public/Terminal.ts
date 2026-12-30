/**
 * Copyright (c) 2018 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { BufferNamespaceApi } from '../../common/public/BufferNamespaceApi';
import { ParserApi } from '../../common/public/ParserApi';
import { UnicodeApi } from '../../common/public/UnicodeApi';
import { IBufferNamespace as IBufferNamespaceApi, IMarker, IModes, IParser, ITerminalAddon, ITerminalInitOnlyOptions, IUnicodeHandling, Terminal as ITerminalApi } from '@xterm/headless';
import { Terminal as TerminalCore } from '../Terminal';
import { setFastPath } from '../../common/fast/FastPath';
import { AddonManager } from '../../common/public/AddonManager';
import { ITerminalOptions } from '../../common/Types';
import { applyTerminalOptions, enumerableOptions, VIEW_SOURCE } from '../../common/services/OptionsService';
import { Disposable } from '../../common/Lifecycle';
import type { IEvent } from '../../common/Event';

class PublicOptionsView {
  private readonly [VIEW_SOURCE]: TerminalCore;
  constructor(core: TerminalCore) { this[VIEW_SOURCE] = core; }
  get cols() { return this[VIEW_SOURCE].optionsService.rawOptions.cols; }
  set cols(_v: any) { throw new Error('Option "cols" can only be set in the constructor'); }
  get rows() { return this[VIEW_SOURCE].optionsService.rawOptions.rows; }
  set rows(_v: any) { throw new Error('Option "rows" can only be set in the constructor'); }
  get showCursorImmediately() { return this[VIEW_SOURCE].optionsService.rawOptions.showCursorImmediately; }
  set showCursorImmediately(v) { this[VIEW_SOURCE].options.showCursorImmediately = v; }
  get cursorBlink() { return this[VIEW_SOURCE].optionsService.rawOptions.cursorBlink; }
  set cursorBlink(v) { this[VIEW_SOURCE].options.cursorBlink = v; }
  get blinkIntervalDuration() { return this[VIEW_SOURCE].optionsService.rawOptions.blinkIntervalDuration; }
  set blinkIntervalDuration(v) { this[VIEW_SOURCE].options.blinkIntervalDuration = v; }
  get cursorStyle() { return this[VIEW_SOURCE].optionsService.rawOptions.cursorStyle; }
  set cursorStyle(v) { this[VIEW_SOURCE].options.cursorStyle = v; }
  get cursorWidth() { return this[VIEW_SOURCE].optionsService.rawOptions.cursorWidth; }
  set cursorWidth(v) { this[VIEW_SOURCE].options.cursorWidth = v; }
  get cursorInactiveStyle() { return this[VIEW_SOURCE].optionsService.rawOptions.cursorInactiveStyle; }
  set cursorInactiveStyle(v) { this[VIEW_SOURCE].options.cursorInactiveStyle = v; }
  get drawBoldTextInBrightColors() { return this[VIEW_SOURCE].optionsService.rawOptions.drawBoldTextInBrightColors; }
  set drawBoldTextInBrightColors(v) { this[VIEW_SOURCE].options.drawBoldTextInBrightColors = v; }
  get documentOverride() { return this[VIEW_SOURCE].optionsService.rawOptions.documentOverride; }
  set documentOverride(v) { this[VIEW_SOURCE].options.documentOverride = v; }
  get fastScrollSensitivity() { return this[VIEW_SOURCE].optionsService.rawOptions.fastScrollSensitivity; }
  set fastScrollSensitivity(v) { this[VIEW_SOURCE].options.fastScrollSensitivity = v; }
  get fontFamily() { return this[VIEW_SOURCE].optionsService.rawOptions.fontFamily; }
  set fontFamily(v) { this[VIEW_SOURCE].options.fontFamily = v; }
  get fontSize() { return this[VIEW_SOURCE].optionsService.rawOptions.fontSize; }
  set fontSize(v) { this[VIEW_SOURCE].options.fontSize = v; }
  get fontWeight() { return this[VIEW_SOURCE].optionsService.rawOptions.fontWeight; }
  set fontWeight(v) { this[VIEW_SOURCE].options.fontWeight = v; }
  get fontWeightBold() { return this[VIEW_SOURCE].optionsService.rawOptions.fontWeightBold; }
  set fontWeightBold(v) { this[VIEW_SOURCE].options.fontWeightBold = v; }
  get ignoreBracketedPasteMode() { return this[VIEW_SOURCE].optionsService.rawOptions.ignoreBracketedPasteMode; }
  set ignoreBracketedPasteMode(v) { this[VIEW_SOURCE].options.ignoreBracketedPasteMode = v; }
  get lineHeight() { return this[VIEW_SOURCE].optionsService.rawOptions.lineHeight; }
  set lineHeight(v) { this[VIEW_SOURCE].options.lineHeight = v; }
  get letterSpacing() { return this[VIEW_SOURCE].optionsService.rawOptions.letterSpacing; }
  set letterSpacing(v) { this[VIEW_SOURCE].options.letterSpacing = v; }
  get linkHandler() { return this[VIEW_SOURCE].optionsService.rawOptions.linkHandler; }
  set linkHandler(v) { this[VIEW_SOURCE].options.linkHandler = v; }
  get logLevel() { return this[VIEW_SOURCE].optionsService.rawOptions.logLevel; }
  set logLevel(v) { this[VIEW_SOURCE].options.logLevel = v; }
  get logger() { return this[VIEW_SOURCE].optionsService.rawOptions.logger; }
  set logger(v) { this[VIEW_SOURCE].options.logger = v; }
  get scrollback() { return this[VIEW_SOURCE].optionsService.rawOptions.scrollback; }
  set scrollback(v) { this[VIEW_SOURCE].options.scrollback = v; }
  get scrollbar() { return this[VIEW_SOURCE].optionsService.rawOptions.scrollbar; }
  set scrollbar(v) { this[VIEW_SOURCE].options.scrollbar = v; }
  get scrollOnEraseInDisplay() { return this[VIEW_SOURCE].optionsService.rawOptions.scrollOnEraseInDisplay; }
  set scrollOnEraseInDisplay(v) { this[VIEW_SOURCE].options.scrollOnEraseInDisplay = v; }
  get scrollOnUserInput() { return this[VIEW_SOURCE].optionsService.rawOptions.scrollOnUserInput; }
  set scrollOnUserInput(v) { this[VIEW_SOURCE].options.scrollOnUserInput = v; }
  get scrollSensitivity() { return this[VIEW_SOURCE].optionsService.rawOptions.scrollSensitivity; }
  set scrollSensitivity(v) { this[VIEW_SOURCE].options.scrollSensitivity = v; }
  get screenReaderMode() { return this[VIEW_SOURCE].optionsService.rawOptions.screenReaderMode; }
  set screenReaderMode(v) { this[VIEW_SOURCE].options.screenReaderMode = v; }
  get smoothScrollDuration() { return this[VIEW_SOURCE].optionsService.rawOptions.smoothScrollDuration; }
  set smoothScrollDuration(v) { this[VIEW_SOURCE].options.smoothScrollDuration = v; }
  get macOptionIsMeta() { return this[VIEW_SOURCE].optionsService.rawOptions.macOptionIsMeta; }
  set macOptionIsMeta(v) { this[VIEW_SOURCE].options.macOptionIsMeta = v; }
  get macOptionClickForcesSelection() { return this[VIEW_SOURCE].optionsService.rawOptions.macOptionClickForcesSelection; }
  set macOptionClickForcesSelection(v) { this[VIEW_SOURCE].options.macOptionClickForcesSelection = v; }
  get minimumContrastRatio() { return this[VIEW_SOURCE].optionsService.rawOptions.minimumContrastRatio; }
  set minimumContrastRatio(v) { this[VIEW_SOURCE].options.minimumContrastRatio = v; }
  get mouseEventsRequireAlt() { return this[VIEW_SOURCE].optionsService.rawOptions.mouseEventsRequireAlt; }
  set mouseEventsRequireAlt(v) { this[VIEW_SOURCE].options.mouseEventsRequireAlt = v; }
  get disableStdin() { return this[VIEW_SOURCE].optionsService.rawOptions.disableStdin; }
  set disableStdin(v) { this[VIEW_SOURCE].options.disableStdin = v; }
  get allowProposedApi() { return this[VIEW_SOURCE].optionsService.rawOptions.allowProposedApi; }
  set allowProposedApi(v) { this[VIEW_SOURCE].options.allowProposedApi = v; }
  get allowTransparency() { return this[VIEW_SOURCE].optionsService.rawOptions.allowTransparency; }
  set allowTransparency(v) { this[VIEW_SOURCE].options.allowTransparency = v; }
  get tabStopWidth() { return this[VIEW_SOURCE].optionsService.rawOptions.tabStopWidth; }
  set tabStopWidth(v) { this[VIEW_SOURCE].options.tabStopWidth = v; }
  get theme() { return this[VIEW_SOURCE].optionsService.rawOptions.theme; }
  set theme(v) { this[VIEW_SOURCE].options.theme = v; }
  get reflowCursorLine() { return this[VIEW_SOURCE].optionsService.rawOptions.reflowCursorLine; }
  set reflowCursorLine(v) { this[VIEW_SOURCE].options.reflowCursorLine = v; }
  get rescaleOverlappingGlyphs() { return this[VIEW_SOURCE].optionsService.rawOptions.rescaleOverlappingGlyphs; }
  set rescaleOverlappingGlyphs(v) { this[VIEW_SOURCE].options.rescaleOverlappingGlyphs = v; }
  get rightClickSelectsWord() { return this[VIEW_SOURCE].optionsService.rawOptions.rightClickSelectsWord; }
  set rightClickSelectsWord(v) { this[VIEW_SOURCE].options.rightClickSelectsWord = v; }
  get windowOptions() { return this[VIEW_SOURCE].optionsService.rawOptions.windowOptions; }
  set windowOptions(v) { this[VIEW_SOURCE].options.windowOptions = v; }
  get windowsPty() { return this[VIEW_SOURCE].optionsService.rawOptions.windowsPty; }
  set windowsPty(v) { this[VIEW_SOURCE].options.windowsPty = v; }
  get wordSeparator() { return this[VIEW_SOURCE].optionsService.rawOptions.wordSeparator; }
  set wordSeparator(v) { this[VIEW_SOURCE].options.wordSeparator = v; }
  get altClickMovesCursor() { return this[VIEW_SOURCE].optionsService.rawOptions.altClickMovesCursor; }
  set altClickMovesCursor(v) { this[VIEW_SOURCE].options.altClickMovesCursor = v; }
  get convertEol() { return this[VIEW_SOURCE].optionsService.rawOptions.convertEol; }
  set convertEol(v) { this[VIEW_SOURCE].options.convertEol = v; }
  get termName() { return this[VIEW_SOURCE].optionsService.rawOptions.termName; }
  set termName(v) { this[VIEW_SOURCE].options.termName = v; }
  get quirks() { return this[VIEW_SOURCE].optionsService.rawOptions.quirks; }
  set quirks(v) { this[VIEW_SOURCE].options.quirks = v; }
  get vtExtensions() { return this[VIEW_SOURCE].optionsService.rawOptions.vtExtensions; }
  set vtExtensions(v) { this[VIEW_SOURCE].options.vtExtensions = v; }
}

export class Terminal extends Disposable implements ITerminalApi {
  // Orca: see "Fast path" in the package README.
  public static setFastPath(on: boolean): void {
    setFastPath(on);
  }

  private _core: TerminalCore;
  private _addonManager: AddonManager;
  private _parser: IParser | undefined;
  private _buffer: BufferNamespaceApi | undefined;
  private _publicOptions: Required<ITerminalOptions>;

  constructor(options?: ITerminalOptions & ITerminalInitOnlyOptions) {
    super();

    this._core = this._register(new TerminalCore(options));
    this._addonManager = this._register(new AddonManager());
    this._publicOptions = enumerableOptions(new PublicOptionsView(this._core));
  }

  private _checkProposedApi(): void {
    if (!this._core.optionsService.options.allowProposedApi) {
      throw new Error('You must set the allowProposedApi option to true to use proposed API');
    }
  }

  public get onBell(): IEvent<void> { return this._core.onBell; }
  public get onBinary(): IEvent<string> { return this._core.onBinary; }
  public get onCursorMove(): IEvent<void> { return this._core.onCursorMove; }
  public get onData(): IEvent<string> { return this._core.onData; }
  public get onLineFeed(): IEvent<void> { return this._core.onLineFeed; }
  public get onRender(): IEvent<{ start: number, end: number }> { return this._core.onRender; }
  public get onResize(): IEvent<{ cols: number, rows: number }> { return this._core.onResize; }
  public get onScroll(): IEvent<number> { return this._core.onScroll; }
  public get onTitleChange(): IEvent<string> { return this._core.onTitleChange; }
  public get onWriteParsed(): IEvent<void> { return this._core.onWriteParsed; }

  public get parser(): IParser {
    this._parser ??= new ParserApi(this._core);
    return this._parser;
  }
  public get unicode(): IUnicodeHandling {
    this._checkProposedApi();
    return new UnicodeApi(this._core);
  }
  public get rows(): number { return this._core.rows; }
  public get cols(): number { return this._core.cols; }
  public get buffer(): IBufferNamespaceApi {
    this._buffer ??= this._register(new BufferNamespaceApi(this._core));
    return this._buffer;
  }
  public get markers(): ReadonlyArray<IMarker> {
    return this._core.markers;
  }
  public get modes(): IModes {
    const m = this._core.coreService.decPrivateModes;
    let mouseTrackingMode: 'none' | 'x10' | 'vt200' | 'drag' | 'any' = 'none';
    switch (this._core.mouseStateService.activeProtocol) {
      case 'X10': mouseTrackingMode = 'x10'; break;
      case 'VT200': mouseTrackingMode = 'vt200'; break;
      case 'DRAG': mouseTrackingMode = 'drag'; break;
      case 'ANY': mouseTrackingMode = 'any'; break;
    }
    return {
      applicationCursorKeysMode: m.applicationCursorKeys,
      applicationKeypadMode: m.applicationKeypad,
      bracketedPasteMode: m.bracketedPasteMode,
      insertMode: this._core.coreService.modes.insertMode,
      mouseTrackingMode: mouseTrackingMode,
      originMode: m.origin,
      reverseWraparoundMode: m.reverseWraparound,
      sendFocusMode: m.sendFocus,
      showCursor: !this._core.coreService.isCursorHidden,
      synchronizedOutputMode: m.synchronizedOutput,
      win32InputMode: m.win32InputMode,
      wraparoundMode: m.wraparound
    };
  }
  public get options(): Required<ITerminalOptions> {
    return this._publicOptions;
  }
  public set options(options: ITerminalOptions) {
    applyTerminalOptions(this._publicOptions, options);
  }
  public input(data: string, wasUserInput: boolean = true): void {
    this._core.input(data, wasUserInput);
  }
  public resize(columns: number, rows: number): void {
    this._verifyIntegers(columns, rows);
    this._core.resize(columns, rows);
  }
  public registerMarker(cursorYOffset: number = 0): IMarker {
    this._verifyIntegers(cursorYOffset);
    return this._core.registerMarker(cursorYOffset);
  }
  public addMarker(cursorYOffset: number): IMarker {
    return this.registerMarker(cursorYOffset);
  }
  public dispose(): void {
    super.dispose();
  }
  public scrollLines(amount: number): void {
    this._verifyIntegers(amount);
    this._core.scrollLines(amount);
  }
  public scrollPages(pageCount: number): void {
    this._verifyIntegers(pageCount);
    this._core.scrollPages(pageCount);
  }
  public scrollToTop(): void {
    this._core.scrollToTop();
  }
  public scrollToBottom(): void {
    this._core.scrollToBottom();
  }
  public scrollToLine(line: number): void {
    this._verifyIntegers(line);
    this._core.scrollToLine(line);
  }
  public clear(): void {
    this._core.clear();
  }
  public write(data: string | Uint8Array, callback?: () => void): void {
    this._core.write(data, callback);
  }
  public writeln(data: string | Uint8Array, callback?: () => void): void {
    this._core.writeln(data, callback);
  }
  public reset(): void {
    this._core.reset();
  }
  public loadAddon(addon: ITerminalAddon): void {
    // TODO: This could cause issues if the addon calls renderer apis
    this._addonManager.loadAddon(this as any, addon);
  }

  private _verifyIntegers(...values: number[]): void {
    for (const value of values) {
      if (value === Infinity || isNaN(value) || value % 1 !== 0) {
        throw new Error('This API only accepts integers');
      }
    }
  }
}
