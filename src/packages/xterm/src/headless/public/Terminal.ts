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
import { applyTerminalOptions } from '../../common/services/OptionsService';
import { Disposable } from '../../common/Lifecycle';
import type { IEvent } from '../../common/Event';

class PublicOptionsView {
  constructor(private readonly _core: TerminalCore) {}
  get cols() { return this._core.optionsService.rawOptions.cols; }
  set cols(_v: any) { throw new Error('Option "cols" can only be set in the constructor'); }
  get rows() { return this._core.optionsService.rawOptions.rows; }
  set rows(_v: any) { throw new Error('Option "rows" can only be set in the constructor'); }
  get showCursorImmediately() { return this._core.optionsService.rawOptions.showCursorImmediately; }
  set showCursorImmediately(v) { this._core.options.showCursorImmediately = v; }
  get cursorBlink() { return this._core.optionsService.rawOptions.cursorBlink; }
  set cursorBlink(v) { this._core.options.cursorBlink = v; }
  get blinkIntervalDuration() { return this._core.optionsService.rawOptions.blinkIntervalDuration; }
  set blinkIntervalDuration(v) { this._core.options.blinkIntervalDuration = v; }
  get cursorStyle() { return this._core.optionsService.rawOptions.cursorStyle; }
  set cursorStyle(v) { this._core.options.cursorStyle = v; }
  get cursorWidth() { return this._core.optionsService.rawOptions.cursorWidth; }
  set cursorWidth(v) { this._core.options.cursorWidth = v; }
  get cursorInactiveStyle() { return this._core.optionsService.rawOptions.cursorInactiveStyle; }
  set cursorInactiveStyle(v) { this._core.options.cursorInactiveStyle = v; }
  get drawBoldTextInBrightColors() { return this._core.optionsService.rawOptions.drawBoldTextInBrightColors; }
  set drawBoldTextInBrightColors(v) { this._core.options.drawBoldTextInBrightColors = v; }
  get documentOverride() { return this._core.optionsService.rawOptions.documentOverride; }
  set documentOverride(v) { this._core.options.documentOverride = v; }
  get fastScrollSensitivity() { return this._core.optionsService.rawOptions.fastScrollSensitivity; }
  set fastScrollSensitivity(v) { this._core.options.fastScrollSensitivity = v; }
  get fontFamily() { return this._core.optionsService.rawOptions.fontFamily; }
  set fontFamily(v) { this._core.options.fontFamily = v; }
  get fontSize() { return this._core.optionsService.rawOptions.fontSize; }
  set fontSize(v) { this._core.options.fontSize = v; }
  get fontWeight() { return this._core.optionsService.rawOptions.fontWeight; }
  set fontWeight(v) { this._core.options.fontWeight = v; }
  get fontWeightBold() { return this._core.optionsService.rawOptions.fontWeightBold; }
  set fontWeightBold(v) { this._core.options.fontWeightBold = v; }
  get ignoreBracketedPasteMode() { return this._core.optionsService.rawOptions.ignoreBracketedPasteMode; }
  set ignoreBracketedPasteMode(v) { this._core.options.ignoreBracketedPasteMode = v; }
  get lineHeight() { return this._core.optionsService.rawOptions.lineHeight; }
  set lineHeight(v) { this._core.options.lineHeight = v; }
  get letterSpacing() { return this._core.optionsService.rawOptions.letterSpacing; }
  set letterSpacing(v) { this._core.options.letterSpacing = v; }
  get linkHandler() { return this._core.optionsService.rawOptions.linkHandler; }
  set linkHandler(v) { this._core.options.linkHandler = v; }
  get logLevel() { return this._core.optionsService.rawOptions.logLevel; }
  set logLevel(v) { this._core.options.logLevel = v; }
  get logger() { return this._core.optionsService.rawOptions.logger; }
  set logger(v) { this._core.options.logger = v; }
  get scrollback() { return this._core.optionsService.rawOptions.scrollback; }
  set scrollback(v) { this._core.options.scrollback = v; }
  get scrollbar() { return this._core.optionsService.rawOptions.scrollbar; }
  set scrollbar(v) { this._core.options.scrollbar = v; }
  get scrollOnEraseInDisplay() { return this._core.optionsService.rawOptions.scrollOnEraseInDisplay; }
  set scrollOnEraseInDisplay(v) { this._core.options.scrollOnEraseInDisplay = v; }
  get scrollOnUserInput() { return this._core.optionsService.rawOptions.scrollOnUserInput; }
  set scrollOnUserInput(v) { this._core.options.scrollOnUserInput = v; }
  get scrollSensitivity() { return this._core.optionsService.rawOptions.scrollSensitivity; }
  set scrollSensitivity(v) { this._core.options.scrollSensitivity = v; }
  get screenReaderMode() { return this._core.optionsService.rawOptions.screenReaderMode; }
  set screenReaderMode(v) { this._core.options.screenReaderMode = v; }
  get smoothScrollDuration() { return this._core.optionsService.rawOptions.smoothScrollDuration; }
  set smoothScrollDuration(v) { this._core.options.smoothScrollDuration = v; }
  get macOptionIsMeta() { return this._core.optionsService.rawOptions.macOptionIsMeta; }
  set macOptionIsMeta(v) { this._core.options.macOptionIsMeta = v; }
  get macOptionClickForcesSelection() { return this._core.optionsService.rawOptions.macOptionClickForcesSelection; }
  set macOptionClickForcesSelection(v) { this._core.options.macOptionClickForcesSelection = v; }
  get minimumContrastRatio() { return this._core.optionsService.rawOptions.minimumContrastRatio; }
  set minimumContrastRatio(v) { this._core.options.minimumContrastRatio = v; }
  get mouseEventsRequireAlt() { return this._core.optionsService.rawOptions.mouseEventsRequireAlt; }
  set mouseEventsRequireAlt(v) { this._core.options.mouseEventsRequireAlt = v; }
  get disableStdin() { return this._core.optionsService.rawOptions.disableStdin; }
  set disableStdin(v) { this._core.options.disableStdin = v; }
  get allowProposedApi() { return this._core.optionsService.rawOptions.allowProposedApi; }
  set allowProposedApi(v) { this._core.options.allowProposedApi = v; }
  get allowTransparency() { return this._core.optionsService.rawOptions.allowTransparency; }
  set allowTransparency(v) { this._core.options.allowTransparency = v; }
  get tabStopWidth() { return this._core.optionsService.rawOptions.tabStopWidth; }
  set tabStopWidth(v) { this._core.options.tabStopWidth = v; }
  get theme() { return this._core.optionsService.rawOptions.theme; }
  set theme(v) { this._core.options.theme = v; }
  get reflowCursorLine() { return this._core.optionsService.rawOptions.reflowCursorLine; }
  set reflowCursorLine(v) { this._core.options.reflowCursorLine = v; }
  get rescaleOverlappingGlyphs() { return this._core.optionsService.rawOptions.rescaleOverlappingGlyphs; }
  set rescaleOverlappingGlyphs(v) { this._core.options.rescaleOverlappingGlyphs = v; }
  get rightClickSelectsWord() { return this._core.optionsService.rawOptions.rightClickSelectsWord; }
  set rightClickSelectsWord(v) { this._core.options.rightClickSelectsWord = v; }
  get windowOptions() { return this._core.optionsService.rawOptions.windowOptions; }
  set windowOptions(v) { this._core.options.windowOptions = v; }
  get windowsPty() { return this._core.optionsService.rawOptions.windowsPty; }
  set windowsPty(v) { this._core.options.windowsPty = v; }
  get wordSeparator() { return this._core.optionsService.rawOptions.wordSeparator; }
  set wordSeparator(v) { this._core.options.wordSeparator = v; }
  get altClickMovesCursor() { return this._core.optionsService.rawOptions.altClickMovesCursor; }
  set altClickMovesCursor(v) { this._core.options.altClickMovesCursor = v; }
  get convertEol() { return this._core.optionsService.rawOptions.convertEol; }
  set convertEol(v) { this._core.options.convertEol = v; }
  get termName() { return this._core.optionsService.rawOptions.termName; }
  set termName(v) { this._core.options.termName = v; }
  get quirks() { return this._core.optionsService.rawOptions.quirks; }
  set quirks(v) { this._core.options.quirks = v; }
  get vtExtensions() { return this._core.optionsService.rawOptions.vtExtensions; }
  set vtExtensions(v) { this._core.options.vtExtensions = v; }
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
    this._publicOptions = new PublicOptionsView(this._core) as unknown as Required<ITerminalOptions>;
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
