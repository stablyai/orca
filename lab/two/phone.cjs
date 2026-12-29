var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/packages/xterm/headless/lib-headless/xterm-headless.js
var require_xterm_headless = __commonJS({
  "src/packages/xterm/headless/lib-headless/xterm-headless.js"(exports2) {
    (() => {
      "use strict";
      var e = { 3132(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.IntervalTimer = t2.MicrotaskTimer = t2.TimeoutTimer = void 0, t2.timeout = function(e3) {
          return new Promise((t3) => setTimeout(t3, e3));
        }, t2.disposableTimeout = function(e3, t3 = 0, i3) {
          const r2 = setTimeout(() => {
            e3(), i3 && n2.dispose();
          }, t3), n2 = (0, s2.toDisposable)(() => {
            clearTimeout(r2);
          });
          return i3?.add(n2), n2;
        };
        const s2 = i2(4812);
        t2.TimeoutTimer = class {
          constructor() {
            this._token = -1, this._isDisposed = false;
          }
          dispose() {
            this.cancel(), this._isDisposed = true;
          }
          cancel() {
            -1 !== this._token && (clearTimeout(this._token), this._token = -1);
          }
          cancelAndSet(e3, t3) {
            if (this._isDisposed) throw new Error("Calling cancelAndSet on a disposed TimeoutTimer");
            this.cancel(), this._token = setTimeout(() => {
              this._token = -1, e3();
            }, t3);
          }
          setIfNotSet(e3, t3) {
            if (this._isDisposed) throw new Error("Calling setIfNotSet on a disposed TimeoutTimer");
            -1 === this._token && (this._token = setTimeout(() => {
              this._token = -1, e3();
            }, t3));
          }
        }, t2.MicrotaskTimer = class {
          constructor() {
            this._isScheduled = false, this._isDisposed = false;
          }
          dispose() {
            this.cancel(), this._isDisposed = true;
          }
          cancel() {
            this._isScheduled = false;
          }
          set(e3) {
            if (this._isDisposed) throw new Error("Calling set on a disposed MicrotaskTimer");
            this._isScheduled || (this._isScheduled = true, queueMicrotask(() => {
              this._isScheduled && (this._isScheduled = false, e3());
            }));
          }
        }, t2.IntervalTimer = class {
          constructor() {
            this._isDisposed = false;
          }
          cancel() {
            this._disposable?.dispose(), this._disposable = void 0;
          }
          cancelAndSet(e3, t3, i3 = globalThis) {
            if (this._isDisposed) throw new Error("Calling cancelAndSet on a disposed IntervalTimer");
            this.cancel();
            const s3 = i3.setInterval(() => {
              e3();
            }, t3);
            this._disposable = { dispose: () => {
              i3.clearInterval(s3), this._disposable = void 0;
            } };
          }
          dispose() {
            this.cancel(), this._isDisposed = true;
          }
        };
      }, 5639(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.CircularList = void 0;
        const s2 = i2(4812), r2 = i2(8636);
        class n2 extends s2.Disposable {
          constructor(e3) {
            super(), this._maxLength = e3, this.onDeleteEmitter = this._register(new r2.Emitter()), this.onDelete = this.onDeleteEmitter.event, this.onInsertEmitter = this._register(new r2.Emitter()), this.onInsert = this.onInsertEmitter.event, this.onTrimEmitter = this._register(new r2.Emitter()), this.onTrim = this.onTrimEmitter.event, this._array = new Array(this._maxLength), this._startIndex = 0, this._length = 0;
          }
          get maxLength() {
            return this._maxLength;
          }
          set maxLength(e3) {
            if (this._maxLength === e3) return;
            const t3 = new Array(e3);
            for (let i3 = 0; i3 < Math.min(e3, this.length); i3++) t3[i3] = this._array[this._getCyclicIndex(i3)];
            this._array = t3, this._maxLength = e3, this._startIndex = 0;
          }
          get length() {
            return this._length;
          }
          set length(e3) {
            if (e3 > this._length) for (let t3 = this._length; t3 < e3; t3++) this._array[t3] = void 0;
            else if (e3 < this._length) for (let t3 = e3; t3 < this._length; t3++) this._array[this._getCyclicIndex(t3)] = void 0;
            this._length = e3;
          }
          get(e3) {
            return this._array[this._getCyclicIndex(e3)];
          }
          set(e3, t3) {
            this._array[this._getCyclicIndex(e3)] = t3;
          }
          push(e3) {
            this._array[this._getCyclicIndex(this._length)] = e3, this._length === this._maxLength ? (this._startIndex = ++this._startIndex % this._maxLength, this.onTrimEmitter.fire(1)) : this._length++;
          }
          recycle() {
            if (this._length !== this._maxLength) throw new Error("Can only recycle when the buffer is full");
            return this._startIndex = ++this._startIndex % this._maxLength, this.onTrimEmitter.fire(1), this._array[this._getCyclicIndex(this._length - 1)];
          }
          get isFull() {
            return this._length === this._maxLength;
          }
          pop() {
            const e3 = this._getCyclicIndex(this._length-- - 1), t3 = this._array[e3];
            return this._array[e3] = void 0, t3;
          }
          splice(e3, t3, ...i3) {
            if (t3) {
              for (let i4 = e3; i4 < this._length - t3; i4++) this._array[this._getCyclicIndex(i4)] = this._array[this._getCyclicIndex(i4 + t3)];
              for (let i4 = Math.max(e3, this._length - t3); i4 < this._length; i4++) this._array[this._getCyclicIndex(i4)] = void 0;
              this._length -= t3, this.onDeleteEmitter.fire({ index: e3, amount: t3 });
            }
            for (let t4 = this._length - 1; t4 >= e3; t4--) this._array[this._getCyclicIndex(t4 + i3.length)] = this._array[this._getCyclicIndex(t4)];
            for (let t4 = 0; t4 < i3.length; t4++) this._array[this._getCyclicIndex(e3 + t4)] = i3[t4];
            if (i3.length && this.onInsertEmitter.fire({ index: e3, amount: i3.length }), this._length + i3.length > this._maxLength) {
              const e4 = this._length + i3.length - this._maxLength;
              this._startIndex += e4, this._length = this._maxLength, this.onTrimEmitter.fire(e4);
            } else this._length += i3.length;
          }
          trimStart(e3) {
            e3 > this._length && (e3 = this._length);
            for (let t3 = 0; t3 < e3; t3++) this._array[this._getCyclicIndex(t3)] = void 0;
            this._startIndex += e3, this._length -= e3, this.onTrimEmitter.fire(e3);
          }
          shiftElements(e3, t3, i3) {
            if (!(t3 <= 0)) {
              if (e3 < 0 || e3 >= this._length) throw new Error("start argument out of range");
              if (e3 + i3 < 0) throw new Error("Cannot shift elements in list beyond index 0");
              if (i3 > 0) {
                for (let s4 = t3 - 1; s4 >= 0; s4--) this.set(e3 + s4 + i3, this.get(e3 + s4));
                const s3 = e3 + t3 + i3 - this._length;
                if (s3 > 0) for (this._length += s3; this._length > this._maxLength; ) this._length--, this._startIndex++, this.onTrimEmitter.fire(1);
              } else for (let s3 = 0; s3 < t3; s3++) this.set(e3 + s3 + i3, this.get(e3 + s3));
            }
          }
          _getCyclicIndex(e3) {
            return (this._startIndex + e3) % this._maxLength;
          }
        }
        t2.CircularList = n2;
      }, 5777(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.CoreTerminal = void 0;
        const s2 = i2(6501), r2 = i2(6025), n2 = i2(7276), a = i2(9640), o = i2(56), h = i2(4071), c2 = i2(6478), l = i2(7428), _ = i2(6415), d = i2(5746), u = i2(5882), f = i2(2486), p = i2(3562), g = i2(8811), v = i2(8636), m = i2(4812);
        let b = false;
        class S extends m.Disposable {
          get onScroll() {
            return this._onScrollApi || (this._onScrollApi = this._register(new v.Emitter()), this._onScroll.event((e3) => {
              this._onScrollApi?.fire(e3.position);
            })), this._onScrollApi.event;
          }
          get cols() {
            return this._bufferService.cols;
          }
          get rows() {
            return this._bufferService.rows;
          }
          get buffers() {
            return this._bufferService.buffers;
          }
          get options() {
            return this.optionsService.options;
          }
          set options(e3) {
            for (const t3 in e3) this.optionsService.options[t3] = e3[t3];
          }
          constructor(e3) {
            super(), this._windowsWrappingHeuristics = this._register(new m.MutableDisposable()), this._onBinary = this._register(new v.Emitter()), this.onBinary = this._onBinary.event, this._onData = this._register(new v.Emitter()), this.onData = this._onData.event, this._onLineFeed = this._register(new v.Emitter()), this.onLineFeed = this._onLineFeed.event, this._onRender = this._register(new v.Emitter()), this.onRender = this._onRender.event, this._onResize = this._register(new v.Emitter()), this.onResize = this._onResize.event, this._onWriteParsed = this._register(new v.Emitter()), this.onWriteParsed = this._onWriteParsed.event, this._onScroll = this._register(new v.Emitter()), this._instantiationService = new r2.InstantiationService(), this.optionsService = this._register(new o.OptionsService(e3)), this._instantiationService.setService(s2.IOptionsService, this.optionsService), this._logService = this._register(this._instantiationService.createInstance(n2.LogService)), this._instantiationService.setService(s2.ILogService, this._logService), this._bufferService = this._register(this._instantiationService.createInstance(a.BufferService)), this._instantiationService.setService(s2.IBufferService, this._bufferService), this.coreService = this._register(this._instantiationService.createInstance(h.CoreService)), this._instantiationService.setService(s2.ICoreService, this.coreService), this.mouseStateService = this._register(this._instantiationService.createInstance(c2.MouseStateService)), this._instantiationService.setService(s2.IMouseStateService, this.mouseStateService), this.unicodeService = this._register(this._instantiationService.createInstance(_.UnicodeService)), this.unicodeService.register(new l.UnicodeV6()), this._instantiationService.setService(s2.IUnicodeService, this.unicodeService), this._charsetService = this._instantiationService.createInstance(d.CharsetService), this._instantiationService.setService(s2.ICharsetService, this._charsetService), this._oscLinkService = this._instantiationService.createInstance(g.OscLinkService), this._instantiationService.setService(s2.IOscLinkService, this._oscLinkService), this._inputHandler = this._register(new f.InputHandler(this._bufferService, this._charsetService, this.coreService, this._logService, this.optionsService, this._oscLinkService, this.mouseStateService, this.unicodeService)), this._register(v.EventUtils.forward(this._inputHandler.onLineFeed, this._onLineFeed)), this._register(v.EventUtils.forward(this._bufferService.onResize, this._onResize)), this._register(v.EventUtils.forward(this.coreService.onData, this._onData)), this._register(v.EventUtils.forward(this.coreService.onBinary, this._onBinary)), this._register(this.coreService.onRequestScrollToBottom(() => this.scrollToBottom(true))), this._register(this.coreService.onUserInput(() => this._writeBuffer.handleUserInput())), this._register(this.optionsService.onMultipleOptionChange(["windowsPty"], () => this._handleWindowsPtyOptionChange())), this._register(this._bufferService.onScroll(() => {
              this._onScroll.fire({ position: this._bufferService.buffer.ydisp }), this._inputHandler.markRangeDirty(this._bufferService.buffer.scrollTop, this._bufferService.buffer.scrollBottom);
            })), this._writeBuffer = this._register(new p.WriteBuffer((e4, t3) => this._inputHandler.parse(e4, t3))), this._register(v.EventUtils.forward(this._writeBuffer.onWriteParsed, this._onWriteParsed));
          }
          setWriteErrorReporter(e3) {
            this._writeBuffer.reportWriteError = e3;
          }
          write(e3, t3) {
            this._writeBuffer.write(e3, t3);
          }
          writeln(e3, t3) {
            let i3 = false;
            this.write(e3, t3 && (() => {
              i3 = true;
            })), this.write("\r\n", t3 && (() => {
              i3 && t3();
            }));
          }
          writeSync(e3, t3) {
            this._logService.logLevel <= s2.LogLevelEnum.WARN && !b && (this._logService.warn("writeSync is unreliable and will be removed soon."), b = true), this._writeBuffer.writeSync(e3, t3);
          }
          input(e3, t3 = true) {
            this.coreService.triggerDataEvent(e3, t3);
          }
          resize(e3, t3) {
            isNaN(e3) || isNaN(t3) || (e3 = Math.max(e3, 2), t3 = Math.max(t3, 1), this._writeBuffer.flushSyncAttempt(), this._bufferService.resize(e3, t3));
          }
          scroll(e3, t3 = false) {
            this._bufferService.scroll(e3, t3);
          }
          scrollLines(e3, t3) {
            this._bufferService.scrollLines(e3, t3);
          }
          scrollPages(e3) {
            this.scrollLines(e3 * (this.rows - 1));
          }
          scrollToTop() {
            this.scrollLines(-this._bufferService.buffer.ydisp);
          }
          scrollToBottom(e3) {
            this.scrollLines(this._bufferService.buffer.ybase - this._bufferService.buffer.ydisp);
          }
          scrollToLine(e3) {
            const t3 = e3 - this._bufferService.buffer.ydisp;
            0 !== t3 && this.scrollLines(t3);
          }
          registerEscHandler(e3, t3) {
            return this._inputHandler.registerEscHandler(e3, t3);
          }
          registerDcsHandler(e3, t3) {
            return this._inputHandler.registerDcsHandler(e3, t3);
          }
          registerCsiHandler(e3, t3) {
            return this._inputHandler.registerCsiHandler(e3, t3);
          }
          registerOscHandler(e3, t3) {
            return this._inputHandler.registerOscHandler(e3, t3);
          }
          registerApcHandler(e3, t3) {
            return this._inputHandler.registerApcHandler(e3, t3);
          }
          _setup() {
            this._handleWindowsPtyOptionChange();
          }
          reset() {
            this._inputHandler.reset(), this._bufferService.reset(), this._charsetService.reset(), this.coreService.reset(), this.mouseStateService.reset();
          }
          _handleWindowsPtyOptionChange() {
            let e3 = false;
            const t3 = this.optionsService.rawOptions.windowsPty;
            t3 && void 0 !== t3.backend && void 0 !== t3.buildNumber && (e3 = !!("conpty" === t3.backend && t3.buildNumber < 21376)), e3 ? this._enableWindowsWrappingHeuristics() : this._windowsWrappingHeuristics.clear();
          }
          _enableWindowsWrappingHeuristics() {
            if (!this._windowsWrappingHeuristics.value) {
              const e3 = [];
              e3.push(this.onLineFeed(u.updateWindowsModeWrappedState.bind(null, this._bufferService))), e3.push(this.registerCsiHandler({ final: "H" }, () => ((0, u.updateWindowsModeWrappedState)(this._bufferService), false))), this._windowsWrappingHeuristics.value = (0, m.toDisposable)(() => {
                for (const t3 of e3) t3.dispose();
              });
            }
          }
        }
        t2.CoreTerminal = S;
      }, 8636(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.EventUtils = t2.Emitter = void 0;
        const s2 = i2(4812);
        var r2;
        t2.Emitter = class {
          constructor() {
            this._listeners = [], this._state = 0;
          }
          get event() {
            return this._event || (this._event = (e3, t3, i3) => {
              if (2 === this._state) return (0, s2.toDisposable)(() => {
              });
              const r3 = { fn: e3, thisArgs: t3 };
              this._prepareMutation(), this._listeners.push(r3);
              const n2 = (0, s2.toDisposable)(() => {
                const e4 = this._listeners.indexOf(r3);
                -1 !== e4 && (this._prepareMutation(), this._listeners.splice(e4, 1));
              });
              return i3 && (Array.isArray(i3) ? i3.push(n2) : i3.add(n2)), n2;
            }), this._event;
          }
          _prepareMutation() {
            1 === this._state && (this._listeners = this._listeners.slice(), this._state = 0);
          }
          fire(e3) {
            if (2 === this._state || !this._listeners.length) return;
            if (1 === this._listeners.length) return void this._listeners[0].fn.call(this._listeners[0].thisArgs, e3);
            this._state = 1;
            const t3 = this._listeners;
            for (let i3 = 0, s3 = t3.length; i3 < s3; ++i3) t3[i3].fn.call(t3[i3].thisArgs, e3);
          }
          dispose() {
            2 !== this._state && (this._state = 2, this._listeners.length = 0);
          }
        }, (function(e3) {
          e3.forward = function(e4, t3) {
            return e4((e5) => t3.fire(e5));
          }, e3.map = function(e4, t3) {
            return (i3, s3, r3) => e4((e5) => i3.call(s3, t3(e5)), void 0, r3);
          }, e3.any = function(...e4) {
            return (t3, i3, r3) => {
              const n2 = new s2.DisposableStore();
              for (const s3 of e4) n2.add(s3((e5) => t3.call(i3, e5)));
              return r3 && (Array.isArray(r3) ? r3.push(n2) : r3.add(n2)), n2;
            };
          }, e3.runAndSubscribe = function(e4, t3, i3) {
            return t3(i3), e4((e5) => t3(e5));
          };
        })(r2 || (t2.EventUtils = r2 = {}));
      }, 2486(e2, t2, i2) {
        var s2 = this && this.__decorate || function(e3, t3, i3, s3) {
          var r3, n3 = arguments.length, a2 = n3 < 3 ? t3 : null === s3 ? s3 = Object.getOwnPropertyDescriptor(t3, i3) : s3;
          if ("object" == typeof Reflect && "function" == typeof Reflect.decorate) a2 = Reflect.decorate(e3, t3, i3, s3);
          else for (var o2 = e3.length - 1; o2 >= 0; o2--) (r3 = e3[o2]) && (a2 = (n3 < 3 ? r3(a2) : n3 > 3 ? r3(t3, i3, a2) : r3(t3, i3)) || a2);
          return n3 > 3 && a2 && Object.defineProperty(t3, i3, a2), a2;
        }, r2 = this && this.__param || function(e3, t3) {
          return function(i3, s3) {
            t3(i3, s3, e3);
          };
        };
        Object.defineProperty(t2, "__esModule", { value: true }), t2.InputHandler = t2.WindowsOptionsReportType = void 0, t2.isValidColorIndex = L;
        const n2 = i2(6760), a = i2(7566), o = i2(1190), h = i2(6717), c2 = i2(4812), l = i2(726), _ = i2(6107), d = i2(8938), u = i2(3055), f = i2(5451), p = i2(6501), g = i2(6415), v = i2(1346), m = i2(9823), b = i2(2607), S = i2(8693), y = i2(8636), C = i2(7804), w = i2(3562), A = i2(118), B = { "(": 0, ")": 1, "*": 2, "+": 3, "-": 1, ".": 2 };
        function k(e3, t3) {
          if (e3 > 24) return t3.setWinLines || false;
          switch (e3) {
            case 1:
              return !!t3.restoreWin;
            case 2:
              return !!t3.minimizeWin;
            case 3:
              return !!t3.setWinPosition;
            case 4:
              return !!t3.setWinSizePixels;
            case 5:
              return !!t3.raiseWin;
            case 6:
              return !!t3.lowerWin;
            case 7:
              return !!t3.refreshWin;
            case 8:
              return !!t3.setWinSizeChars;
            case 9:
              return !!t3.maximizeWin;
            case 10:
              return !!t3.fullscreenWin;
            case 11:
              return !!t3.getWinState;
            case 13:
              return !!t3.getWinPosition;
            case 14:
              return !!t3.getWinSizePixels;
            case 15:
              return !!t3.getScreenSizePixels;
            case 16:
              return !!t3.getCellSizePixels;
            case 18:
              return !!t3.getWinSizeChars;
            case 19:
              return !!t3.getScreenSizeChars;
            case 20:
              return !!t3.getIconTitle;
            case 21:
              return !!t3.getWinTitle;
            case 22:
              return !!t3.pushTitle;
            case 23:
              return !!t3.popTitle;
            case 24:
              return !!t3.setWinLines;
          }
          return false;
        }
        var x;
        !(function(e3) {
          e3[e3.GET_WIN_SIZE_PIXELS = 0] = "GET_WIN_SIZE_PIXELS", e3[e3.GET_CELL_SIZE_PIXELS = 1] = "GET_CELL_SIZE_PIXELS";
        })(x || (t2.WindowsOptionsReportType = x = {}));
        let E = 0;
        class D extends c2.Disposable {
          getAttrData() {
            return this._curAttrData;
          }
          constructor(e3, t3, i3, s3, r3, a2, o2, c3, d2 = new h.EscapeSequenceParser()) {
            super(), this._bufferService = e3, this._charsetService = t3, this._coreService = i3, this._logService = s3, this._optionsService = r3, this._oscLinkService = a2, this._mouseStateService = o2, this._unicodeService = c3, this._parser = d2, this._parseBuffer = new Uint32Array(4096), this._stringDecoder = new l.StringToUtf32(), this._utf8Decoder = new l.Utf8ToUtf32(), this._windowTitle = "", this._iconName = "", this._windowTitleStack = [], this._iconNameStack = [], this._curAttrData = _.DEFAULT_ATTR_DATA.clone(), this._eraseAttrDataInternal = _.DEFAULT_ATTR_DATA.clone(), this._onRequestBell = this._register(new y.Emitter()), this.onRequestBell = this._onRequestBell.event, this._onRequestRefreshRows = this._register(new y.Emitter()), this.onRequestRefreshRows = this._onRequestRefreshRows.event, this._onWillSynchronizeOutput = this._register(new y.Emitter()), this.onWillSynchronizeOutput = this._onWillSynchronizeOutput.event, this._onRequestReset = this._register(new y.Emitter()), this.onRequestReset = this._onRequestReset.event, this._onRequestSendFocus = this._register(new y.Emitter()), this.onRequestSendFocus = this._onRequestSendFocus.event, this._onRequestSyncScrollBar = this._register(new y.Emitter()), this.onRequestSyncScrollBar = this._onRequestSyncScrollBar.event, this._onRequestWindowsOptionsReport = this._register(new y.Emitter()), this.onRequestWindowsOptionsReport = this._onRequestWindowsOptionsReport.event, this._onA11yChar = this._register(new y.Emitter()), this.onA11yChar = this._onA11yChar.event, this._onA11yTab = this._register(new y.Emitter()), this.onA11yTab = this._onA11yTab.event, this._onCursorMove = this._register(new y.Emitter()), this.onCursorMove = this._onCursorMove.event, this._onLineFeed = this._register(new y.Emitter()), this.onLineFeed = this._onLineFeed.event, this._onScroll = this._register(new y.Emitter()), this.onScroll = this._onScroll.event, this._onTitleChange = this._register(new y.Emitter()), this.onTitleChange = this._onTitleChange.event, this._onColor = this._register(new y.Emitter()), this.onColor = this._onColor.event, this._onRequestColorSchemeQuery = this._register(new y.Emitter()), this.onRequestColorSchemeQuery = this._onRequestColorSchemeQuery.event, this._parseStack = { paused: false, cursorStartX: 0, cursorStartY: 0, decodedLength: 0, position: 0 }, this._specialColors = [256, 257, 258], this._register(this._parser), this._dirtyRowTracker = new T(this._bufferService), this._activeBuffer = this._bufferService.buffer, this._register(this._bufferService.buffers.onBufferActivate((e4) => this._activeBuffer = e4.activeBuffer)), this._parser.setCsiHandlerFallback((e4, t4) => {
              this._logService.debug("Unknown CSI code: ", { identifier: this._parser.identToString(e4), params: t4.toArray() });
            }), this._parser.setEscHandlerFallback((e4) => {
              this._logService.debug("Unknown ESC code: ", { identifier: this._parser.identToString(e4) });
            }), this._parser.setExecuteHandlerFallback((e4) => {
              this._logService.debug("Unknown EXECUTE code: ", { code: e4 });
            }), this._parser.setOscHandlerFallback((e4, t4, i4) => {
              this._logService.debug("Unknown OSC code: ", { identifier: e4, action: t4, data: i4 });
            }), this._parser.setDcsHandlerFallback((e4, t4, i4) => {
              "HOOK" === t4 && (i4 = i4.toArray()), this._logService.debug("Unknown DCS code: ", { identifier: this._parser.identToString(e4), action: t4, payload: i4 });
            }), this._parser.setApcHandlerFallback((e4, t4, i4) => {
              this._logService.debug("Unknown APC code: ", { identifier: this._parser.identToString(e4), action: t4, payload: i4 });
            }), this._parser.setPrintHandler((e4, t4, i4) => this.print(e4, t4, i4)), this._parser.registerCsiHandler({ final: "@" }, (e4) => this.insertChars(e4)), this._parser.registerCsiHandler({ intermediates: " ", final: "@" }, (e4) => this.scrollLeft(e4)), this._parser.registerCsiHandler({ final: "A" }, (e4) => this.cursorUp(e4)), this._parser.registerCsiHandler({ intermediates: " ", final: "A" }, (e4) => this.scrollRight(e4)), this._parser.registerCsiHandler({ final: "B" }, (e4) => this.cursorDown(e4)), this._parser.registerCsiHandler({ final: "C" }, (e4) => this.cursorForward(e4)), this._parser.registerCsiHandler({ final: "D" }, (e4) => this.cursorBackward(e4)), this._parser.registerCsiHandler({ final: "E" }, (e4) => this.cursorNextLine(e4)), this._parser.registerCsiHandler({ final: "F" }, (e4) => this.cursorPrecedingLine(e4)), this._parser.registerCsiHandler({ final: "G" }, (e4) => this.cursorCharAbsolute(e4)), this._parser.registerCsiHandler({ final: "H" }, (e4) => this.cursorPosition(e4)), this._parser.registerCsiHandler({ final: "I" }, (e4) => this.cursorForwardTab(e4)), this._parser.registerCsiHandler({ final: "J" }, (e4) => this.eraseInDisplay(e4, false)), this._parser.registerCsiHandler({ prefix: "?", final: "J" }, (e4) => this.eraseInDisplay(e4, true)), this._parser.registerCsiHandler({ final: "K" }, (e4) => this.eraseInLine(e4, false)), this._parser.registerCsiHandler({ prefix: "?", final: "K" }, (e4) => this.eraseInLine(e4, true)), this._parser.registerCsiHandler({ final: "L" }, (e4) => this.insertLines(e4)), this._parser.registerCsiHandler({ final: "M" }, (e4) => this.deleteLines(e4)), this._parser.registerCsiHandler({ final: "P" }, (e4) => this.deleteChars(e4)), this._parser.registerCsiHandler({ final: "S" }, (e4) => this.scrollUp(e4)), this._parser.registerCsiHandler({ final: "T" }, (e4) => this.scrollDown(e4)), this._parser.registerCsiHandler({ final: "X" }, (e4) => this.eraseChars(e4)), this._parser.registerCsiHandler({ final: "Z" }, (e4) => this.cursorBackwardTab(e4)), this._parser.registerCsiHandler({ final: "^" }, (e4) => this.scrollDown(e4)), this._parser.registerCsiHandler({ final: "`" }, (e4) => this.charPosAbsolute(e4)), this._parser.registerCsiHandler({ final: "a" }, (e4) => this.hPositionRelative(e4)), this._parser.registerCsiHandler({ final: "b" }, (e4) => this.repeatPrecedingCharacter(e4)), this._parser.registerCsiHandler({ final: "c" }, (e4) => this.sendDeviceAttributesPrimary(e4)), this._parser.registerCsiHandler({ prefix: ">", final: "c" }, (e4) => this.sendDeviceAttributesSecondary(e4)), this._parser.registerCsiHandler({ final: "d" }, (e4) => this.linePosAbsolute(e4)), this._parser.registerCsiHandler({ final: "e" }, (e4) => this.vPositionRelative(e4)), this._parser.registerCsiHandler({ final: "f" }, (e4) => this.hVPosition(e4)), this._parser.registerCsiHandler({ final: "g" }, (e4) => this.tabClear(e4)), this._parser.registerCsiHandler({ final: "h" }, (e4) => this.setMode(e4)), this._parser.registerCsiHandler({ prefix: "?", final: "h" }, (e4) => this.setModePrivate(e4)), this._parser.registerCsiHandler({ final: "l" }, (e4) => this.resetMode(e4)), this._parser.registerCsiHandler({ prefix: "?", final: "l" }, (e4) => this.resetModePrivate(e4)), this._parser.registerCsiHandler({ final: "m" }, (e4) => this.charAttributes(e4)), this._parser.registerCsiHandler({ final: "n" }, (e4) => this.deviceStatus(e4)), this._parser.registerCsiHandler({ prefix: "?", final: "n" }, (e4) => this.deviceStatusPrivate(e4)), this._parser.registerCsiHandler({ intermediates: "!", final: "p" }, (e4) => this.softReset(e4)), this._parser.registerCsiHandler({ prefix: ">", final: "q" }, (e4) => this.sendXtVersion(e4)), this._parser.registerCsiHandler({ intermediates: " ", final: "q" }, (e4) => this.setCursorStyle(e4)), this._parser.registerCsiHandler({ final: "r" }, (e4) => this.setScrollRegion(e4)), this._parser.registerCsiHandler({ final: "s" }, (e4) => this.saveCursor(e4)), this._parser.registerCsiHandler({ final: "t" }, (e4) => this.windowOptions(e4)), this._parser.registerCsiHandler({ final: "u" }, (e4) => this.restoreCursor(e4)), this._parser.registerCsiHandler({ intermediates: "'", final: "}" }, (e4) => this.insertColumns(e4)), this._parser.registerCsiHandler({ intermediates: "'", final: "~" }, (e4) => this.deleteColumns(e4)), this._parser.registerCsiHandler({ intermediates: '"', final: "q" }, (e4) => this.selectProtected(e4)), this._parser.registerCsiHandler({ intermediates: "$", final: "p" }, (e4) => this.requestMode(e4, true)), this._parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, (e4) => this.requestMode(e4, false)), this._parser.registerCsiHandler({ prefix: "=", final: "u" }, (e4) => this.kittyKeyboardSet(e4)), this._parser.registerCsiHandler({ prefix: "?", final: "u" }, (e4) => this.kittyKeyboardQuery(e4)), this._parser.registerCsiHandler({ prefix: ">", final: "u" }, (e4) => this.kittyKeyboardPush(e4)), this._parser.registerCsiHandler({ prefix: "<", final: "u" }, (e4) => this.kittyKeyboardPop(e4)), this._parser.setExecuteHandler("\x07", () => this.bell()), this._parser.setExecuteHandler("\n", () => this.lineFeed()), this._parser.setExecuteHandler("\v", () => this.lineFeed()), this._parser.setExecuteHandler("\f", () => this.lineFeed()), this._parser.setExecuteHandler("\r", () => this.carriageReturn()), this._parser.setExecuteHandler("\b", () => this.backspace()), this._parser.setExecuteHandler("	", () => this.tab()), this._parser.setExecuteHandler("", () => this.shiftOut()), this._parser.setExecuteHandler("", () => this.shiftIn()), this._parser.setExecuteHandler("\x84", () => this.index()), this._parser.setExecuteHandler("\x85", () => this.nextLine()), this._parser.setExecuteHandler("\x88", () => this.tabSet()), this._parser.registerOscHandler(0, new v.OscHandler((e4) => (this.setTitle(e4), this.setIconName(e4), true))), this._parser.registerOscHandler(1, new v.OscHandler((e4) => this.setIconName(e4))), this._parser.registerOscHandler(2, new v.OscHandler((e4) => this.setTitle(e4))), this._parser.registerOscHandler(4, new v.OscHandler((e4) => this.setOrReportIndexedColor(e4))), this._parser.registerOscHandler(8, new v.OscHandler((e4) => this.setHyperlink(e4))), this._parser.registerOscHandler(10, new v.OscHandler((e4) => this.setOrReportFgColor(e4))), this._parser.registerOscHandler(11, new v.OscHandler((e4) => this.setOrReportBgColor(e4))), this._parser.registerOscHandler(12, new v.OscHandler((e4) => this.setOrReportCursorColor(e4))), this._parser.registerOscHandler(104, new v.OscHandler((e4) => this.restoreIndexedColor(e4))), this._parser.registerOscHandler(110, new v.OscHandler((e4) => this.restoreFgColor(e4))), this._parser.registerOscHandler(111, new v.OscHandler((e4) => this.restoreBgColor(e4))), this._parser.registerOscHandler(112, new v.OscHandler((e4) => this.restoreCursorColor(e4))), this._parser.registerEscHandler({ final: "7" }, () => this.saveCursor()), this._parser.registerEscHandler({ final: "8" }, () => this.restoreCursor()), this._parser.registerEscHandler({ final: "D" }, () => this.index()), this._parser.registerEscHandler({ final: "E" }, () => this.nextLine()), this._parser.registerEscHandler({ final: "H" }, () => this.tabSet()), this._parser.registerEscHandler({ final: "M" }, () => this.reverseIndex()), this._parser.registerEscHandler({ final: "=" }, () => this.keypadApplicationMode()), this._parser.registerEscHandler({ final: ">" }, () => this.keypadNumericMode()), this._parser.registerEscHandler({ final: "c" }, () => this.fullReset()), this._parser.registerEscHandler({ final: "n" }, () => this.setgLevel(2)), this._parser.registerEscHandler({ final: "o" }, () => this.setgLevel(3)), this._parser.registerEscHandler({ final: "|" }, () => this.setgLevel(3)), this._parser.registerEscHandler({ final: "}" }, () => this.setgLevel(2)), this._parser.registerEscHandler({ final: "~" }, () => this.setgLevel(1)), this._parser.registerEscHandler({ intermediates: "%", final: "@" }, () => this.selectDefaultCharset()), this._parser.registerEscHandler({ intermediates: "%", final: "G" }, () => this.selectDefaultCharset());
            for (const e4 in n2.CHARSETS) this._parser.registerEscHandler({ intermediates: "(", final: e4 }, () => this.selectCharset("(" + e4)), this._parser.registerEscHandler({ intermediates: ")", final: e4 }, () => this.selectCharset(")" + e4)), this._parser.registerEscHandler({ intermediates: "*", final: e4 }, () => this.selectCharset("*" + e4)), this._parser.registerEscHandler({ intermediates: "+", final: e4 }, () => this.selectCharset("+" + e4)), this._parser.registerEscHandler({ intermediates: "-", final: e4 }, () => this.selectCharset("-" + e4)), this._parser.registerEscHandler({ intermediates: ".", final: e4 }, () => this.selectCharset("." + e4)), this._parser.registerEscHandler({ intermediates: "/", final: e4 }, () => this.selectCharset("/" + e4));
            this._parser.registerEscHandler({ intermediates: "#", final: "8" }, () => this.screenAlignmentPattern()), this._parser.setErrorHandler((e4) => (this._logService.error("Parsing error: ", e4), e4)), this._parser.registerDcsHandler({ intermediates: "$", final: "q" }, new m.DcsHandler((e4, t4) => this.requestStatusString(e4, t4)));
          }
          _preserveStack(e3, t3, i3, s3) {
            this._parseStack.paused = true, this._parseStack.cursorStartX = e3, this._parseStack.cursorStartY = t3, this._parseStack.decodedLength = i3, this._parseStack.position = s3;
          }
          _logSlowResolvingAsync(e3) {
            if (this._logService.logLevel <= p.LogLevelEnum.WARN) {
              let t3;
              const i3 = new Promise((e4, i4) => {
                t3 = setTimeout(() => i4("#SLOW_TIMEOUT"), 5e3);
              });
              Promise.race([e3, i3]).then(() => {
                void 0 !== t3 && clearTimeout(t3);
              }, (e4) => {
                if (void 0 !== t3 && clearTimeout(t3), "#SLOW_TIMEOUT" !== e4) throw e4;
                console.warn("async parser handler taking longer than 5000 ms");
              });
            }
          }
          _getCurrentLinkId() {
            return this._curAttrData.extended.urlId;
          }
          _decode(e3) {
            const t3 = e3.length + ("string" == typeof e3 && this._stringDecoder.hasPendingHighSurrogate ? 1 : 0);
            return this._parseBuffer.length < t3 && (this._parseBuffer = (0, o.borrowParseBuffer)(t3)), "string" == typeof e3 ? this._stringDecoder.decode(e3, this._parseBuffer) : this._utf8Decoder.decode(e3, this._parseBuffer);
          }
          parse(e3, t3) {
            let i3, s3 = this._activeBuffer.x, r3 = this._activeBuffer.y, n3 = 0;
            const a2 = this._parseStack.paused;
            let h2;
            try {
              if (a2) {
                if (s3 = this._parseStack.cursorStartX, r3 = this._parseStack.cursorStartY, i3 = this._parser.parse(this._parseBuffer, this._parseStack.decodedLength, t3)) return this._logSlowResolvingAsync(i3), i3;
                this._parseStack.paused = false, e3.length > 131072 && (n3 = this._parseStack.position + 131072);
              }
              if (this._logService.logLevel <= p.LogLevelEnum.DEBUG && this._logService.debug("parsing data " + ("string" == typeof e3 ? ` "${e3}"` : ` "${Array.prototype.map.call(e3, (e4) => String.fromCharCode(e4)).join("")}"`)), this._logService.logLevel === p.LogLevelEnum.TRACE && this._logService.trace("parsing data (codes)", "string" == typeof e3 ? e3.split("").map((e4) => e4.charCodeAt(0)) : e3), a2 || this._dirtyRowTracker.clearRange(), e3.length > 131072) for (let t4 = n3; t4 < e3.length; t4 += 131072) {
                const n4 = t4 + 131072 < e3.length ? t4 + 131072 : e3.length, a3 = this._decode("string" == typeof e3 ? e3.substring(t4, n4) : e3.subarray(t4, n4));
                if (i3 = this._parser.parse(this._parseBuffer, a3)) return this._preserveStack(s3, r3, a3, t4), this._logSlowResolvingAsync(i3), i3;
              }
              else if (!a2) {
                const t4 = this._decode(e3);
                if (i3 = this._parser.parse(this._parseBuffer, t4)) return this._preserveStack(s3, r3, t4, 0), this._logSlowResolvingAsync(i3), i3;
              }
            } catch (t4) {
              this._parseStack.paused = false, "string" == typeof e3 ? this._stringDecoder.clear() : this._utf8Decoder.clear(), h2 = { error: t4 }, this._parser.reset(true);
            }
            if (this._parseBuffer = (0, o.releaseParseBuffer)(this._parseBuffer), this._activeBuffer.x !== s3 || this._activeBuffer.y !== r3) try {
              this._onCursorMove.fire();
            } catch (e4) {
              h2 ??= { error: new w.WriteNotificationError(e4) };
            }
            try {
              const e4 = this._bufferService.rows;
              if (h2) this._onRequestRefreshRows.fire({ start: 0, end: e4 - 1 });
              else {
                const t4 = this._activeBuffer.ybase - this._activeBuffer.ydisp, i4 = this._dirtyRowTracker.start + t4;
                i4 < e4 && this._onRequestRefreshRows.fire({ start: i4, end: Math.min(this._dirtyRowTracker.end + t4, e4 - 1) });
              }
            } catch (e4) {
              h2 ??= { error: new w.WriteNotificationError(e4) };
            }
            if (h2) throw h2.error;
          }
          print(e3, t3, i3) {
            do {
              t3 = this._printRun(e3, t3, i3);
            } while (t3 < i3);
          }
          _printRun(e3, t3, i3) {
            let s3, r3;
            const n3 = this._charsetService.charset, a2 = this._optionsService.rawOptions.screenReaderMode;
            let o2 = this._bufferService.cols;
            const h2 = this._coreService.decPrivateModes.wraparound, c3 = this._coreService.modes.insertMode, u2 = this._curAttrData;
            let f2 = this._activeBuffer.lines.get(this._activeBuffer.ybase + this._activeBuffer.y);
            if (!f2) return i3;
            this._dirtyRowTracker.markDirty(this._activeBuffer.y), this._activeBuffer.x && i3 - t3 > 0 && 2 === f2.getWidth(this._activeBuffer.x - 1) && f2.setCellFromCodepoint(this._activeBuffer.x - 1, 0, 1, u2);
            const p2 = 0 !== u2.extended.underlineColor && !u2.hasExtendedAttrs() && (0, A.hasKittyPlaceholder)(e3, t3, i3);
            p2 && (u2.bg |= 268435456), this._unicodeService.activeVersion;
            let v2 = this._parser.precedingJoinState;
            for (let p3 = t3; p3 < i3; ++p3) {
              if (s3 = e3[p3], 173 === s3) continue;
              if (s3 < 127 && n3) {
                const e4 = n3[String.fromCharCode(s3)];
                e4 && (s3 = e4.charCodeAt(0));
              }
              const t4 = this._unicodeService.charProperties(s3, v2);
              r3 = g.UnicodeService.extractWidth(t4);
              const m2 = g.UnicodeService.extractShouldJoin(t4), b2 = m2 ? g.UnicodeService.extractWidth(v2) : 0;
              v2 = t4;
              const S2 = this._getCurrentLinkId();
              if (S2 && this._oscLinkService.addLineToLink(S2, this._activeBuffer.ybase + this._activeBuffer.y), this._activeBuffer.x + r3 - b2 > o2) {
                if (h2) {
                  const e4 = f2;
                  let t5 = this._activeBuffer.x - b2;
                  if (this._activeBuffer.x = b2, this._activeBuffer.y++, this._activeBuffer.y === this._activeBuffer.scrollBottom + 1) {
                    if (this._activeBuffer.y--, this._bufferService.scroll(this._eraseAttrData(), true), u2 !== this._curAttrData) return this._parser.precedingJoinState = 0, p3;
                  } else this._activeBuffer.y >= this._bufferService.rows && (this._activeBuffer.y = this._bufferService.rows - 1), this._activeBuffer.setWrapped(this._activeBuffer.ybase + this._activeBuffer.y, true);
                  if (f2 = this._activeBuffer.lines.get(this._activeBuffer.ybase + this._activeBuffer.y), !f2) return i3;
                  for (b2 > 0 && f2 instanceof _.BufferLine && f2.copyCellsFrom(e4, t5, 0, b2, false); t5 < o2 && t5 < e4.length; ) e4.setCellFromCodepoint(t5++, 0, 1, u2);
                  o2 = this._bufferService.cols;
                } else if (this._activeBuffer.x = o2 - 1, 2 === r3) {
                  a2 && this._onA11yChar.fire((0, l.stringFromCodePoint)(s3));
                  continue;
                }
              }
              if (a2 && this._onA11yChar.fire((0, l.stringFromCodePoint)(s3)), m2 && this._activeBuffer.x) {
                const e4 = f2.getWidth(this._activeBuffer.x - 1) ? 1 : 2;
                f2.addCodepointToCell(this._activeBuffer.x - e4, s3, r3);
                for (let e5 = r3 - b2; --e5 >= 0; ) f2.setCellFromCodepoint(this._activeBuffer.x++, 0, 0, u2);
                continue;
              }
              if (c3 && (f2.insertCells(this._activeBuffer.x, r3 - b2, this._activeBuffer.getNullCell(u2)), 2 === f2.getWidth(o2 - 1) && f2.setCellFromCodepoint(o2 - 1, d.NULL_CELL_CODE, d.NULL_CELL_WIDTH, u2)), f2.setCellFromCodepoint(this._activeBuffer.x++, s3, r3, u2), r3 > 0) for (; --r3; ) f2.setCellFromCodepoint(this._activeBuffer.x++, 0, 0, u2);
            }
            return this._parser.precedingJoinState = v2, p2 && u2.updateExtended(), this._activeBuffer.x < o2 && i3 - t3 > 0 && 0 === f2.getWidth(this._activeBuffer.x) && !f2.hasContent(this._activeBuffer.x) && f2.setCellFromCodepoint(this._activeBuffer.x, 0, 1, u2), this._dirtyRowTracker.markDirty(this._activeBuffer.y), i3;
          }
          registerCsiHandler(e3, t3) {
            return "t" !== e3.final || e3.prefix || e3.intermediates ? this._parser.registerCsiHandler(e3, t3) : this._parser.registerCsiHandler(e3, (e4) => !k(e4.params[0], this._optionsService.rawOptions.windowOptions) || t3(e4));
          }
          registerDcsHandler(e3, t3) {
            return this._parser.registerDcsHandler(e3, new m.DcsHandler(t3));
          }
          registerEscHandler(e3, t3) {
            return this._parser.registerEscHandler(e3, t3);
          }
          registerOscHandler(e3, t3) {
            return this._parser.registerOscHandler(e3, new v.OscHandler(t3));
          }
          registerApcHandler(e3, t3) {
            return this._parser.registerApcHandler(e3, new b.ApcHandler(t3));
          }
          bell() {
            return this._onRequestBell.fire(), true;
          }
          lineFeed() {
            return this._dirtyRowTracker.markDirty(this._activeBuffer.y), this._optionsService.rawOptions.convertEol && (this._activeBuffer.x = 0), this._activeBuffer.y++, this._activeBuffer.y === this._activeBuffer.scrollBottom + 1 ? (this._activeBuffer.y--, this._bufferService.scroll(this._eraseAttrData())) : this._activeBuffer.y >= this._bufferService.rows ? this._activeBuffer.y = this._bufferService.rows - 1 : this._activeBuffer.setWrapped(this._activeBuffer.ybase + this._activeBuffer.y, false), this._activeBuffer.x >= this._bufferService.cols && this._activeBuffer.x--, this._dirtyRowTracker.markDirty(this._activeBuffer.y), this._onLineFeed.fire(), true;
          }
          carriageReturn() {
            return this._activeBuffer.x = 0, true;
          }
          backspace() {
            if (!this._coreService.decPrivateModes.reverseWraparound) return this._restrictCursor(), this._activeBuffer.x > 0 && this._activeBuffer.x--, true;
            if (this._restrictCursor(this._bufferService.cols), this._activeBuffer.x > 0) this._activeBuffer.x--;
            else if (0 === this._activeBuffer.x && this._activeBuffer.y > this._activeBuffer.scrollTop && this._activeBuffer.y <= this._activeBuffer.scrollBottom && this._activeBuffer.lines.get(this._activeBuffer.ybase + this._activeBuffer.y)?.isWrapped) {
              this._activeBuffer.setWrapped(this._activeBuffer.ybase + this._activeBuffer.y, false), this._activeBuffer.y--, this._activeBuffer.x = this._bufferService.cols - 1;
              const e3 = this._activeBuffer.lines.get(this._activeBuffer.ybase + this._activeBuffer.y);
              e3.hasWidth(this._activeBuffer.x) && !e3.hasContent(this._activeBuffer.x) && this._activeBuffer.x--;
            }
            return this._restrictCursor(), true;
          }
          tab() {
            if (this._activeBuffer.x >= this._bufferService.cols) return true;
            const e3 = this._activeBuffer.x;
            return this._activeBuffer.x = this._activeBuffer.nextStop(), this._optionsService.rawOptions.screenReaderMode && this._onA11yTab.fire(this._activeBuffer.x - e3), true;
          }
          shiftOut() {
            return this._charsetService.setgLevel(1), true;
          }
          shiftIn() {
            return this._charsetService.setgLevel(0), true;
          }
          _restrictCursor(e3 = this._bufferService.cols - 1) {
            this._activeBuffer.x = Math.min(e3, Math.max(0, this._activeBuffer.x)), this._activeBuffer.y = this._coreService.decPrivateModes.origin ? Math.min(this._activeBuffer.scrollBottom, Math.max(this._activeBuffer.scrollTop, this._activeBuffer.y)) : Math.min(this._bufferService.rows - 1, Math.max(0, this._activeBuffer.y)), this._dirtyRowTracker.markDirty(this._activeBuffer.y);
          }
          _setCursor(e3, t3) {
            this._dirtyRowTracker.markDirty(this._activeBuffer.y), this._coreService.decPrivateModes.origin ? (this._activeBuffer.x = e3, this._activeBuffer.y = this._activeBuffer.scrollTop + t3) : (this._activeBuffer.x = e3, this._activeBuffer.y = t3), this._restrictCursor(), this._dirtyRowTracker.markDirty(this._activeBuffer.y);
          }
          _moveCursor(e3, t3) {
            this._restrictCursor(), this._setCursor(this._activeBuffer.x + e3, this._activeBuffer.y + t3);
          }
          cursorUp(e3) {
            const t3 = this._activeBuffer.y - this._activeBuffer.scrollTop;
            return t3 >= 0 ? this._moveCursor(0, -Math.min(t3, e3.params[0] || 1)) : this._moveCursor(0, -(e3.params[0] || 1)), true;
          }
          cursorDown(e3) {
            const t3 = this._activeBuffer.scrollBottom - this._activeBuffer.y;
            return t3 >= 0 ? this._moveCursor(0, Math.min(t3, e3.params[0] || 1)) : this._moveCursor(0, e3.params[0] || 1), true;
          }
          cursorForward(e3) {
            return this._moveCursor(e3.params[0] || 1, 0), true;
          }
          cursorBackward(e3) {
            return this._moveCursor(-(e3.params[0] || 1), 0), true;
          }
          cursorNextLine(e3) {
            return this.cursorDown(e3), this._activeBuffer.x = 0, true;
          }
          cursorPrecedingLine(e3) {
            return this.cursorUp(e3), this._activeBuffer.x = 0, true;
          }
          cursorCharAbsolute(e3) {
            return this._setCursor((e3.params[0] || 1) - 1, this._activeBuffer.y), true;
          }
          cursorPosition(e3) {
            return this._setCursor(e3.length >= 2 ? (e3.params[1] || 1) - 1 : 0, (e3.params[0] || 1) - 1), true;
          }
          charPosAbsolute(e3) {
            return this._setCursor((e3.params[0] || 1) - 1, this._activeBuffer.y), true;
          }
          hPositionRelative(e3) {
            return this._moveCursor(e3.params[0] || 1, 0), true;
          }
          linePosAbsolute(e3) {
            return this._setCursor(this._activeBuffer.x, (e3.params[0] || 1) - 1), true;
          }
          vPositionRelative(e3) {
            return this._moveCursor(0, e3.params[0] || 1), true;
          }
          hVPosition(e3) {
            return this.cursorPosition(e3), true;
          }
          tabClear(e3) {
            const t3 = e3.params[0];
            return 0 === t3 ? delete this._activeBuffer.tabs[this._activeBuffer.x] : 3 === t3 && (this._activeBuffer.tabs = []), true;
          }
          cursorForwardTab(e3) {
            if (this._activeBuffer.x >= this._bufferService.cols) return true;
            let t3 = e3.params[0] || 1;
            for (; t3--; ) this._activeBuffer.x = this._activeBuffer.nextStop();
            return true;
          }
          cursorBackwardTab(e3) {
            if (this._activeBuffer.x >= this._bufferService.cols) return true;
            let t3 = e3.params[0] || 1;
            for (; t3--; ) this._activeBuffer.x = this._activeBuffer.prevStop();
            return true;
          }
          selectProtected(e3) {
            const t3 = e3.params[0];
            return 1 === t3 && (this._curAttrData.bg |= 536870912), 2 !== t3 && 0 !== t3 || (this._curAttrData.bg &= -536870913), true;
          }
          _eraseInBufferLine(e3, t3, i3, s3 = false, r3 = false) {
            const n3 = this._activeBuffer.lines.get(this._activeBuffer.ybase + e3);
            n3 && (n3.replaceCells(t3, i3, this._activeBuffer.getNullCell(this._eraseAttrData()), r3), s3 && this._activeBuffer.setWrapped(this._activeBuffer.ybase + e3, false));
          }
          _resetBufferLine(e3, t3 = false) {
            const i3 = this._activeBuffer.lines.get(this._activeBuffer.ybase + e3);
            i3 && (i3.fill(this._activeBuffer.getNullCell(this._eraseAttrData()), t3), this._bufferService.buffer.clearMarkers(this._activeBuffer.ybase + e3), this._activeBuffer.setWrapped(this._activeBuffer.ybase + e3, false));
          }
          eraseInDisplay(e3, t3 = false) {
            let i3;
            switch (this._restrictCursor(this._bufferService.cols), e3.params[0]) {
              case 0:
                for (i3 = this._activeBuffer.y, this._dirtyRowTracker.markDirty(i3), this._eraseInBufferLine(i3++, this._activeBuffer.x, this._bufferService.cols, 0 === this._activeBuffer.x, t3); i3 < this._bufferService.rows; i3++) this._resetBufferLine(i3, t3);
                this._dirtyRowTracker.markDirty(i3);
                break;
              case 1:
                for (i3 = this._activeBuffer.y, this._dirtyRowTracker.markDirty(i3), this._eraseInBufferLine(i3, 0, this._activeBuffer.x + 1, true, t3), this._activeBuffer.x + 1 >= this._bufferService.cols && this._activeBuffer.setWrapped(i3 + 1, false); i3--; ) this._resetBufferLine(i3, t3);
                this._dirtyRowTracker.markDirty(0);
                break;
              case 2:
                if (this._optionsService.rawOptions.scrollOnEraseInDisplay) {
                  for (i3 = this._bufferService.rows, this._dirtyRowTracker.markRangeDirty(0, i3 - 1); i3--; ) {
                    const e5 = this._activeBuffer.lines.get(this._activeBuffer.ybase + i3);
                    if (e5?.getTrimmedLength()) break;
                  }
                  for (; i3 >= 0; i3--) this._bufferService.scroll(this._eraseAttrData());
                } else {
                  for (i3 = this._bufferService.rows, this._dirtyRowTracker.markDirty(i3 - 1); i3--; ) this._resetBufferLine(i3, t3);
                  this._dirtyRowTracker.markDirty(0);
                }
                break;
              case 3:
                const e4 = this._activeBuffer.lines.length - this._bufferService.rows;
                e4 > 0 && (this._activeBuffer.lines.trimStart(e4), this._activeBuffer.ybase = Math.max(this._activeBuffer.ybase - e4, 0), this._activeBuffer.ydisp = Math.max(this._activeBuffer.ydisp - e4, 0), this._activeBuffer === this._bufferService.buffers.normal && (this._bufferService.isUserScrolling = false), this._onScroll.fire(0));
            }
            return true;
          }
          eraseInLine(e3, t3 = false) {
            switch (this._restrictCursor(this._bufferService.cols), e3.params[0]) {
              case 0:
                this._eraseInBufferLine(this._activeBuffer.y, this._activeBuffer.x, this._bufferService.cols, 0 === this._activeBuffer.x, t3);
                break;
              case 1:
                this._eraseInBufferLine(this._activeBuffer.y, 0, this._activeBuffer.x + 1, false, t3);
                break;
              case 2:
                this._eraseInBufferLine(this._activeBuffer.y, 0, this._bufferService.cols, true, t3);
            }
            return this._dirtyRowTracker.markDirty(this._activeBuffer.y), true;
          }
          insertLines(e3) {
            this._restrictCursor();
            let t3 = e3.params[0] || 1;
            if (this._activeBuffer.y > this._activeBuffer.scrollBottom || this._activeBuffer.y < this._activeBuffer.scrollTop) return true;
            const i3 = this._activeBuffer.ybase + this._activeBuffer.y, s3 = this._bufferService.rows - 1 - this._activeBuffer.scrollBottom, r3 = this._bufferService.rows - 1 + this._activeBuffer.ybase - s3 + 1;
            for (; t3--; ) this._activeBuffer.lines.splice(r3 - 1, 1), this._activeBuffer.lines.splice(i3, 0, this._activeBuffer.getBlankLine(this._eraseAttrData()));
            return this._dirtyRowTracker.markRangeDirty(this._activeBuffer.y, this._activeBuffer.scrollBottom), this._activeBuffer.x = 0, true;
          }
          deleteLines(e3) {
            this._restrictCursor();
            let t3 = e3.params[0] || 1;
            if (this._activeBuffer.y > this._activeBuffer.scrollBottom || this._activeBuffer.y < this._activeBuffer.scrollTop) return true;
            const i3 = this._activeBuffer.ybase + this._activeBuffer.y;
            let s3;
            for (s3 = this._bufferService.rows - 1 - this._activeBuffer.scrollBottom, s3 = this._bufferService.rows - 1 + this._activeBuffer.ybase - s3; t3--; ) this._activeBuffer.lines.splice(i3, 1), this._activeBuffer.lines.splice(s3, 0, this._activeBuffer.getBlankLine(this._eraseAttrData()));
            return this._dirtyRowTracker.markRangeDirty(this._activeBuffer.y, this._activeBuffer.scrollBottom), this._activeBuffer.x = 0, true;
          }
          insertChars(e3) {
            this._restrictCursor();
            const t3 = this._activeBuffer.lines.get(this._activeBuffer.ybase + this._activeBuffer.y);
            return t3 && (t3.insertCells(this._activeBuffer.x, e3.params[0] || 1, this._activeBuffer.getNullCell(this._eraseAttrData())), this._dirtyRowTracker.markDirty(this._activeBuffer.y)), true;
          }
          deleteChars(e3) {
            this._restrictCursor();
            const t3 = this._activeBuffer.lines.get(this._activeBuffer.ybase + this._activeBuffer.y);
            return t3 && (t3.deleteCells(this._activeBuffer.x, e3.params[0] || 1, this._activeBuffer.getNullCell(this._eraseAttrData())), this._dirtyRowTracker.markDirty(this._activeBuffer.y)), true;
          }
          scrollUp(e3) {
            let t3 = e3.params[0] || 1;
            for (; t3--; ) this._activeBuffer.lines.splice(this._activeBuffer.ybase + this._activeBuffer.scrollTop, 1), this._activeBuffer.lines.splice(this._activeBuffer.ybase + this._activeBuffer.scrollBottom, 0, this._activeBuffer.getBlankLine(this._eraseAttrData()));
            return this._dirtyRowTracker.markRangeDirty(this._activeBuffer.scrollTop, this._activeBuffer.scrollBottom), true;
          }
          scrollDown(e3) {
            let t3 = e3.params[0] || 1;
            for (; t3--; ) this._activeBuffer.lines.splice(this._activeBuffer.ybase + this._activeBuffer.scrollBottom, 1), this._activeBuffer.lines.splice(this._activeBuffer.ybase + this._activeBuffer.scrollTop, 0, this._activeBuffer.getBlankLine(_.DEFAULT_ATTR_DATA));
            return this._dirtyRowTracker.markRangeDirty(this._activeBuffer.scrollTop, this._activeBuffer.scrollBottom), true;
          }
          scrollLeft(e3) {
            if (this._activeBuffer.y > this._activeBuffer.scrollBottom || this._activeBuffer.y < this._activeBuffer.scrollTop) return true;
            const t3 = e3.params[0] || 1;
            for (let e4 = this._activeBuffer.scrollTop; e4 <= this._activeBuffer.scrollBottom; ++e4) {
              const i3 = this._activeBuffer.ybase + e4;
              this._activeBuffer.lines.get(i3).deleteCells(0, t3, this._activeBuffer.getNullCell(this._eraseAttrData())), this._activeBuffer.setWrapped(i3, false);
            }
            return this._dirtyRowTracker.markRangeDirty(this._activeBuffer.scrollTop, this._activeBuffer.scrollBottom), true;
          }
          scrollRight(e3) {
            if (this._activeBuffer.y > this._activeBuffer.scrollBottom || this._activeBuffer.y < this._activeBuffer.scrollTop) return true;
            const t3 = e3.params[0] || 1;
            for (let e4 = this._activeBuffer.scrollTop; e4 <= this._activeBuffer.scrollBottom; ++e4) {
              const i3 = this._activeBuffer.ybase + e4, s3 = this._activeBuffer.lines.get(i3);
              this._activeBuffer.setWrapped(i3, false), s3.insertCells(0, t3, this._activeBuffer.getNullCell(this._eraseAttrData()));
            }
            return this._dirtyRowTracker.markRangeDirty(this._activeBuffer.scrollTop, this._activeBuffer.scrollBottom), true;
          }
          insertColumns(e3) {
            if (this._activeBuffer.y > this._activeBuffer.scrollBottom || this._activeBuffer.y < this._activeBuffer.scrollTop) return true;
            const t3 = e3.params[0] || 1;
            for (let e4 = this._activeBuffer.scrollTop; e4 <= this._activeBuffer.scrollBottom; ++e4) {
              const i3 = this._activeBuffer.ybase + e4;
              this._activeBuffer.setWrapped(i3, false), this._activeBuffer.lines.get(i3).insertCells(this._activeBuffer.x, t3, this._activeBuffer.getNullCell(this._eraseAttrData()));
            }
            return this._dirtyRowTracker.markRangeDirty(this._activeBuffer.scrollTop, this._activeBuffer.scrollBottom), true;
          }
          deleteColumns(e3) {
            if (this._activeBuffer.y > this._activeBuffer.scrollBottom || this._activeBuffer.y < this._activeBuffer.scrollTop) return true;
            const t3 = e3.params[0] || 1;
            for (let e4 = this._activeBuffer.scrollTop; e4 <= this._activeBuffer.scrollBottom; ++e4) {
              const i3 = this._activeBuffer.ybase + e4, s3 = this._activeBuffer.lines.get(i3);
              this._activeBuffer.setWrapped(i3, false), s3.deleteCells(this._activeBuffer.x, t3, this._activeBuffer.getNullCell(this._eraseAttrData()));
            }
            return this._dirtyRowTracker.markRangeDirty(this._activeBuffer.scrollTop, this._activeBuffer.scrollBottom), true;
          }
          eraseChars(e3) {
            this._restrictCursor();
            const t3 = this._activeBuffer.lines.get(this._activeBuffer.ybase + this._activeBuffer.y);
            return t3 && (t3.replaceCells(this._activeBuffer.x, this._activeBuffer.x + (e3.params[0] || 1), this._activeBuffer.getNullCell(this._eraseAttrData())), this._dirtyRowTracker.markDirty(this._activeBuffer.y)), true;
          }
          repeatPrecedingCharacter(e3) {
            const t3 = this._parser.precedingJoinState;
            if (!t3) return true;
            const i3 = e3.params[0] || 1, s3 = g.UnicodeService.extractWidth(t3), r3 = this._activeBuffer.x - s3, n3 = this._activeBuffer.lines.get(this._activeBuffer.ybase + this._activeBuffer.y).getString(r3), o2 = new Uint32Array(n3.length * i3);
            let h2 = 0;
            for (let e4 = 0; e4 < n3.length; ) {
              const t4 = n3.codePointAt(e4) || 0;
              o2[h2++] = t4, e4 += t4 > 65535 ? 2 : 1;
            }
            let c3 = h2;
            for (let e4 = 1; e4 < i3; ++e4) o2.copyWithin(c3, 0, h2), c3 += h2;
            if (a.isFastPathOn && this._parser.groundRun) {
              const e4 = this._parser.groundRun(o2, 0, c3);
              return e4 < c3 && this.print(o2, e4, c3), true;
            }
            return this.print(o2, 0, c3), true;
          }
          sendDeviceAttributesPrimary(e3) {
            return e3.params[0] > 0 || (this._is("xterm") || this._is("rxvt-unicode") || this._is("screen") ? this._coreService.triggerDataEvent("\x1B[?1;2c") : this._is("linux") && this._coreService.triggerDataEvent("\x1B[?6c")), true;
          }
          sendDeviceAttributesSecondary(e3) {
            return e3.params[0] > 0 || (this._is("xterm") ? this._coreService.triggerDataEvent("\x1B[>0;276;0c") : this._is("rxvt-unicode") ? this._coreService.triggerDataEvent("\x1B[>85;95;0c") : this._is("linux") ? this._coreService.triggerDataEvent(e3.params[0] + "c") : this._is("screen") && this._coreService.triggerDataEvent("\x1B[>83;40003;0c")), true;
          }
          sendXtVersion(e3) {
            return e3.params[0] > 0 || this._coreService.triggerDataEvent(`\x1BP>|xterm.js(${C.XTERM_VERSION})\x1B\\`), true;
          }
          _is(e3) {
            return (this._optionsService.rawOptions.termName + "").startsWith(e3);
          }
          setMode(e3) {
            for (let t3 = 0; t3 < e3.length; t3++) switch (e3.params[t3]) {
              case 4:
                this._coreService.modes.insertMode = true;
                break;
              case 20:
                this._optionsService.options.convertEol = true;
            }
            return true;
          }
          setModePrivate(e3) {
            for (let t3 = 0; t3 < e3.length; t3++) switch (e3.params[t3]) {
              case 1:
                this._coreService.decPrivateModes.applicationCursorKeys = true;
                break;
              case 2:
                this._charsetService.setgCharset(0, n2.DEFAULT_CHARSET), this._charsetService.setgCharset(1, n2.DEFAULT_CHARSET), this._charsetService.setgCharset(2, n2.DEFAULT_CHARSET), this._charsetService.setgCharset(3, n2.DEFAULT_CHARSET);
                break;
              case 3:
                this._optionsService.rawOptions.windowOptions.setWinLines && (this._bufferService.resize(132, this._bufferService.rows), this._onRequestReset.fire());
                break;
              case 6:
                this._coreService.decPrivateModes.origin = true, this._setCursor(0, 0);
                break;
              case 7:
                this._coreService.decPrivateModes.wraparound = true;
                break;
              case 12:
                this._optionsService.rawOptions.quirks?.allowSetCursorBlink && (this._optionsService.options.cursorBlink = true);
                break;
              case 45:
                this._coreService.decPrivateModes.reverseWraparound = true;
                break;
              case 66:
                this._logService.debug("Serial port requested application keypad."), this._coreService.decPrivateModes.applicationKeypad = true, this._onRequestSyncScrollBar.fire();
                break;
              case 9:
                this._mouseStateService.activeProtocol = "X10";
                break;
              case 1e3:
                this._mouseStateService.activeProtocol = "VT200";
                break;
              case 1002:
                this._mouseStateService.activeProtocol = "DRAG";
                break;
              case 1003:
                this._mouseStateService.activeProtocol = "ANY";
                break;
              case 1004:
                this._coreService.decPrivateModes.sendFocus = true, this._onRequestSendFocus.fire();
                break;
              case 1005:
                this._logService.debug("DECSET 1005 not supported (see #2507)");
                break;
              case 1006:
                this._mouseStateService.activeEncoding = "SGR";
                break;
              case 1015:
                this._logService.debug("DECSET 1015 not supported (see #2507)");
                break;
              case 1016:
                this._mouseStateService.activeEncoding = "SGR_PIXELS";
                break;
              case 25:
                this._coreService.isCursorHidden = false;
                break;
              case 1048:
                this.saveCursor();
                break;
              case 1049:
                this.saveCursor();
              case 47:
              case 1047:
                if (this._optionsService.rawOptions.vtExtensions?.kittyKeyboard) {
                  const e4 = this._coreService.kittyKeyboard;
                  e4.mainFlags = e4.flags, e4.flags = e4.altFlags;
                }
                this._bufferService.buffers.activateAltBuffer(this._eraseAttrData()), this._coreService.isCursorInitialized = true, this._onRequestRefreshRows.fire(void 0), this._onRequestSyncScrollBar.fire();
                break;
              case 2004:
                this._coreService.decPrivateModes.bracketedPasteMode = true;
                break;
              case 2026:
                this._onWillSynchronizeOutput.fire(), this._coreService.decPrivateModes.synchronizedOutput = true;
                break;
              case 2031:
                (this._optionsService.rawOptions.vtExtensions?.colorSchemeQuery ?? 1) && (this._coreService.decPrivateModes.colorSchemeUpdates = true);
                break;
              case 9001:
                this._optionsService.rawOptions.vtExtensions?.win32InputMode && (this._coreService.decPrivateModes.win32InputMode = true);
            }
            return true;
          }
          resetMode(e3) {
            for (let t3 = 0; t3 < e3.length; t3++) switch (e3.params[t3]) {
              case 4:
                this._coreService.modes.insertMode = false;
                break;
              case 20:
                this._optionsService.options.convertEol = false;
            }
            return true;
          }
          resetModePrivate(e3) {
            for (let t3 = 0; t3 < e3.length; t3++) switch (e3.params[t3]) {
              case 1:
                this._coreService.decPrivateModes.applicationCursorKeys = false;
                break;
              case 3:
                this._optionsService.rawOptions.windowOptions.setWinLines && (this._bufferService.resize(80, this._bufferService.rows), this._onRequestReset.fire());
                break;
              case 6:
                this._coreService.decPrivateModes.origin = false, this._setCursor(0, 0);
                break;
              case 7:
                this._coreService.decPrivateModes.wraparound = false;
                break;
              case 12:
                this._optionsService.rawOptions.quirks?.allowSetCursorBlink && (this._optionsService.options.cursorBlink = false);
                break;
              case 45:
                this._coreService.decPrivateModes.reverseWraparound = false;
                break;
              case 66:
                this._logService.debug("Switching back to normal keypad."), this._coreService.decPrivateModes.applicationKeypad = false, this._onRequestSyncScrollBar.fire();
                break;
              case 9:
              case 1e3:
              case 1002:
              case 1003:
                this._mouseStateService.activeProtocol = "NONE";
                break;
              case 1004:
                this._coreService.decPrivateModes.sendFocus = false;
                break;
              case 1005:
                this._logService.debug("DECRST 1005 not supported (see #2507)");
                break;
              case 1006:
              case 1016:
                this._mouseStateService.activeEncoding = "DEFAULT";
                break;
              case 1015:
                this._logService.debug("DECRST 1015 not supported (see #2507)");
                break;
              case 25:
                this._coreService.isCursorHidden = true;
                break;
              case 1048:
                this.restoreCursor();
                break;
              case 1049:
              case 47:
              case 1047:
                if (this._optionsService.rawOptions.vtExtensions?.kittyKeyboard) {
                  const e4 = this._coreService.kittyKeyboard;
                  e4.altFlags = e4.flags, e4.flags = e4.mainFlags;
                }
                this._bufferService.buffers.activateNormalBuffer(), 1049 === e3.params[t3] && this.restoreCursor(), this._coreService.isCursorInitialized = true, this._onRequestRefreshRows.fire(void 0), this._onRequestSyncScrollBar.fire();
                break;
              case 2004:
                this._coreService.decPrivateModes.bracketedPasteMode = false;
                break;
              case 2026: {
                const e4 = false;
                this._coreService.decPrivateModes.synchronizedOutput = false, this._onRequestRefreshRows.fire(e4 ? { start: this._dirtyRowTracker.start, end: this._dirtyRowTracker.end } : void 0);
                break;
              }
              case 2031:
                (this._optionsService.rawOptions.vtExtensions?.colorSchemeQuery ?? 1) && (this._coreService.decPrivateModes.colorSchemeUpdates = false);
                break;
              case 9001:
                this._optionsService.rawOptions.vtExtensions?.win32InputMode && (this._coreService.decPrivateModes.win32InputMode = false);
            }
            return true;
          }
          requestMode(e3, t3) {
            const i3 = this._coreService.decPrivateModes, { activeProtocol: s3, activeEncoding: r3 } = this._mouseStateService, n3 = this._coreService, { buffers: a2, cols: o2 } = this._bufferService, { active: h2, alt: c3 } = a2, l2 = this._optionsService.rawOptions, _2 = (e4, i4) => (n3.triggerDataEvent(`\x1B[${t3 ? "" : "?"}${e4};${i4}$y`), true), d2 = (e4) => e4 ? 1 : 2, u2 = e3.params[0];
            return t3 ? _2(u2, 2 === u2 ? 4 : 4 === u2 ? d2(n3.modes.insertMode) : 12 === u2 ? 3 : 20 === u2 ? d2(l2.convertEol) : 0) : 1 === u2 ? _2(u2, d2(i3.applicationCursorKeys)) : 3 === u2 ? _2(u2, l2.windowOptions.setWinLines ? 80 === o2 ? 2 : 132 === o2 ? 1 : 0 : 0) : 6 === u2 ? _2(u2, d2(i3.origin)) : 7 === u2 ? _2(u2, d2(i3.wraparound)) : 8 === u2 ? _2(u2, 3) : 9 === u2 ? _2(u2, d2("X10" === s3)) : 12 === u2 ? _2(u2, d2(l2.cursorBlink)) : 25 === u2 ? _2(u2, d2(!n3.isCursorHidden)) : 45 === u2 ? _2(u2, d2(i3.reverseWraparound)) : 66 === u2 ? _2(u2, d2(i3.applicationKeypad)) : 67 === u2 ? _2(u2, 4) : 1e3 === u2 ? _2(u2, d2("VT200" === s3)) : 1002 === u2 ? _2(u2, d2("DRAG" === s3)) : 1003 === u2 ? _2(u2, d2("ANY" === s3)) : 1004 === u2 ? _2(u2, d2(i3.sendFocus)) : 1005 === u2 ? _2(u2, 4) : 1006 === u2 ? _2(u2, d2("SGR" === r3)) : 1015 === u2 ? _2(u2, 4) : 1016 === u2 ? _2(u2, d2("SGR_PIXELS" === r3)) : 1048 === u2 ? _2(u2, 1) : 47 === u2 || 1047 === u2 || 1049 === u2 ? _2(u2, d2(h2 === c3)) : 2004 === u2 ? _2(u2, d2(i3.bracketedPasteMode)) : 2026 === u2 ? _2(u2, d2(i3.synchronizedOutput)) : 9001 === u2 && this._optionsService.rawOptions.vtExtensions?.win32InputMode ? _2(u2, d2(i3.win32InputMode)) : _2(u2, 0);
          }
          _updateAttrColor(e3, t3, i3, s3, r3) {
            return 2 === t3 ? (e3 |= 50331648, e3 &= -16777216, e3 |= f.AttributeData.fromColorRGB([i3, s3, r3])) : 5 === t3 && (e3 &= -67108864, e3 |= 33554432 | 255 & i3), e3;
          }
          _extractColor(e3, t3, i3) {
            const s3 = [0, 0, -1, 0, 0, 0];
            let r3 = 0, n3 = 0;
            do {
              if (s3[n3 + r3] = e3.params[t3 + n3], e3.hasSubParams(t3 + n3)) {
                const i4 = e3.getSubParams(t3 + n3), a2 = i4.length + n3 === 4 && -1 !== i4[1 - n3];
                let o2 = 0;
                do {
                  (5 === s3[1] || 2 === s3[1] && a2) && (r3 = 1), s3[n3 + o2 + 1 + r3] = i4[o2];
                } while (++o2 < i4.length && o2 + n3 + 1 + r3 < s3.length);
                break;
              }
              if (5 === s3[1] && n3 + r3 >= 2 || 2 === s3[1] && n3 + r3 >= 5) break;
              s3[1] && (r3 = 1);
            } while (++n3 + t3 < e3.length && n3 + r3 < s3.length);
            for (let e4 = 2; e4 < s3.length; ++e4) -1 === s3[e4] && (s3[e4] = 0);
            switch (s3[0]) {
              case 38:
                i3.fg = this._updateAttrColor(i3.fg, s3[1], s3[3], s3[4], s3[5]);
                break;
              case 48:
                i3.bg = this._updateAttrColor(i3.bg, s3[1], s3[3], s3[4], s3[5]);
                break;
              case 58:
                i3.extended = i3.extended.clone(), i3.extended.underlineColor = this._updateAttrColor(i3.extended.underlineColor, s3[1], s3[3], s3[4], s3[5]), i3.updateExtended();
            }
            return n3;
          }
          _processUnderline(e3, t3) {
            t3.extended = t3.extended.clone(), (!~e3 || e3 > 5) && (e3 = 1), t3.extended.underlineStyle = e3, t3.fg |= 268435456, 0 === e3 && (t3.fg &= -268435457), t3.updateExtended();
          }
          _processSGR0(e3) {
            e3.fg = _.DEFAULT_ATTR_DATA.fg, e3.bg = _.DEFAULT_ATTR_DATA.bg, e3.extended = e3.extended.clone(), e3.extended.underlineStyle = 0, e3.extended.underlineColor &= -67108864, e3.updateExtended();
          }
          charAttributes(e3) {
            if (1 === e3.length && 0 === e3.params[0]) return this._processSGR0(this._curAttrData), true;
            const t3 = e3.length;
            let i3;
            const s3 = this._curAttrData;
            for (let r3 = 0; r3 < t3; r3++) i3 = e3.params[r3], i3 >= 30 && i3 <= 37 ? (s3.fg &= -67108864, s3.fg |= 16777216 | i3 - 30) : i3 >= 40 && i3 <= 47 ? (s3.bg &= -67108864, s3.bg |= 16777216 | i3 - 40) : i3 >= 90 && i3 <= 97 ? (s3.fg &= -67108864, s3.fg |= 16777224 | i3 - 90) : i3 >= 100 && i3 <= 107 ? (s3.bg &= -67108864, s3.bg |= 16777224 | i3 - 100) : 0 === i3 ? this._processSGR0(s3) : 1 === i3 ? s3.fg |= 134217728 : 3 === i3 ? s3.bg |= 67108864 : 4 === i3 ? (s3.fg |= 268435456, this._processUnderline(e3.hasSubParams(r3) ? e3.getSubParams(r3)[0] : 1, s3)) : 5 === i3 ? s3.fg |= 536870912 : 7 === i3 ? s3.fg |= 67108864 : 8 === i3 ? s3.fg |= 1073741824 : 9 === i3 ? s3.fg |= 2147483648 : 2 === i3 ? s3.bg |= 134217728 : 21 === i3 ? this._processUnderline(2, s3) : 22 === i3 ? (s3.fg &= -134217729, s3.bg &= -134217729) : 23 === i3 ? s3.bg &= -67108865 : 24 === i3 ? (s3.fg &= -268435457, this._processUnderline(0, s3)) : 25 === i3 ? s3.fg &= -536870913 : 27 === i3 ? s3.fg &= -67108865 : 28 === i3 ? s3.fg &= -1073741825 : 29 === i3 ? s3.fg &= 2147483647 : 39 === i3 ? (s3.fg &= -67108864, s3.fg |= 16777215 & _.DEFAULT_ATTR_DATA.fg) : 49 === i3 ? (s3.bg &= -67108864, s3.bg |= 16777215 & _.DEFAULT_ATTR_DATA.bg) : 38 === i3 || 48 === i3 || 58 === i3 ? r3 += this._extractColor(e3, r3, s3) : 53 === i3 ? s3.bg |= 1073741824 : 55 === i3 ? s3.bg &= -1073741825 : 221 === i3 && (this._optionsService.rawOptions.vtExtensions?.kittySgrBoldFaintControl ?? 1) ? s3.fg &= -134217729 : 222 === i3 && (this._optionsService.rawOptions.vtExtensions?.kittySgrBoldFaintControl ?? 1) ? s3.bg &= -134217729 : 59 === i3 ? (s3.extended = s3.extended.clone(), s3.extended.underlineColor = -1, s3.updateExtended()) : this._logService.debug("Unknown SGR attribute: %d.", i3);
            return true;
          }
          deviceStatus(e3) {
            switch (e3.params[0]) {
              case 5:
                this._coreService.triggerDataEvent("\x1B[0n");
                break;
              case 6:
                const e4 = this._activeBuffer.y + 1, t3 = this._activeBuffer.x + 1;
                this._coreService.triggerDataEvent(`\x1B[${e4};${t3}R`);
            }
            return true;
          }
          deviceStatusPrivate(e3) {
            switch (e3.params[0]) {
              case 6:
                const e4 = this._activeBuffer.y + 1, t3 = this._activeBuffer.x + 1;
                this._coreService.triggerDataEvent(`\x1B[?${e4};${t3}R`);
                break;
              case 15:
              case 25:
              case 26:
              case 53:
                break;
              case 996:
                (this._optionsService.rawOptions.vtExtensions?.colorSchemeQuery ?? 1) && this._onRequestColorSchemeQuery.fire();
            }
            return true;
          }
          softReset(e3) {
            return this._coreService.isCursorHidden = false, this._onRequestSyncScrollBar.fire(), this._activeBuffer.scrollTop = 0, this._activeBuffer.scrollBottom = this._bufferService.rows - 1, this._curAttrData = _.DEFAULT_ATTR_DATA.clone(), this._coreService.reset(), this._charsetService.reset(), this._activeBuffer.savedX = 0, this._activeBuffer.savedY = this._activeBuffer.ybase, this._activeBuffer.savedCurAttrData.fg = this._curAttrData.fg, this._activeBuffer.savedCurAttrData.bg = this._curAttrData.bg, this._activeBuffer.savedCurAttrData.extended = this._curAttrData.extended, this._activeBuffer.savedCharset = this._charsetService.charset, this._coreService.decPrivateModes.origin = false, true;
          }
          setCursorStyle(e3) {
            const t3 = 0 === e3.length ? 1 : e3.params[0];
            if (0 === t3) this._coreService.decPrivateModes.cursorStyle = void 0, this._coreService.decPrivateModes.cursorBlink = void 0;
            else {
              switch (t3) {
                case 1:
                case 2:
                  this._coreService.decPrivateModes.cursorStyle = "block";
                  break;
                case 3:
                case 4:
                  this._coreService.decPrivateModes.cursorStyle = "underline";
                  break;
                case 5:
                case 6:
                  this._coreService.decPrivateModes.cursorStyle = "bar";
              }
              const e4 = t3 % 2 == 1;
              this._coreService.decPrivateModes.cursorBlink = e4;
            }
            return true;
          }
          setScrollRegion(e3) {
            const t3 = e3.params[0] || 1;
            let i3;
            return (e3.length < 2 || (i3 = e3.params[1]) > this._bufferService.rows || 0 === i3) && (i3 = this._bufferService.rows), i3 > t3 && (this._activeBuffer.scrollTop = t3 - 1, this._activeBuffer.scrollBottom = i3 - 1, this._setCursor(0, 0)), true;
          }
          windowOptions(e3) {
            if (!k(e3.params[0], this._optionsService.rawOptions.windowOptions)) return true;
            const t3 = e3.length > 1 ? e3.params[1] : 0;
            switch (e3.params[0]) {
              case 14:
                2 !== t3 && this._onRequestWindowsOptionsReport.fire(x.GET_WIN_SIZE_PIXELS);
                break;
              case 16:
                this._onRequestWindowsOptionsReport.fire(x.GET_CELL_SIZE_PIXELS);
                break;
              case 18:
                this._bufferService && this._coreService.triggerDataEvent(`\x1B[8;${this._bufferService.rows};${this._bufferService.cols}t`);
                break;
              case 22:
                0 !== t3 && 2 !== t3 || (this._windowTitleStack.push(this._windowTitle), this._windowTitleStack.length > 10 && this._windowTitleStack.shift()), 0 !== t3 && 1 !== t3 || (this._iconNameStack.push(this._iconName), this._iconNameStack.length > 10 && this._iconNameStack.shift());
                break;
              case 23:
                0 !== t3 && 2 !== t3 || this._windowTitleStack.length && this.setTitle(this._windowTitleStack.pop()), 0 !== t3 && 1 !== t3 || this._iconNameStack.length && this.setIconName(this._iconNameStack.pop());
            }
            return true;
          }
          saveCursor(e3) {
            return this._activeBuffer.savedX = this._activeBuffer.x, this._activeBuffer.savedY = this._activeBuffer.ybase + this._activeBuffer.y, this._activeBuffer.savedCurAttrData.fg = this._curAttrData.fg, this._activeBuffer.savedCurAttrData.bg = this._curAttrData.bg, this._activeBuffer.savedCurAttrData.extended = this._curAttrData.extended, this._activeBuffer.savedCharset = this._charsetService.charset, this._activeBuffer.savedCharsets = this._charsetService.charsets.slice(), this._activeBuffer.savedGlevel = this._charsetService.glevel, this._activeBuffer.savedOriginMode = this._coreService.decPrivateModes.origin, this._activeBuffer.savedWraparoundMode = this._coreService.decPrivateModes.wraparound, true;
          }
          restoreCursor(e3) {
            this._activeBuffer.x = this._activeBuffer.savedX || 0, this._activeBuffer.y = Math.max(this._activeBuffer.savedY - this._activeBuffer.ybase, 0), this._curAttrData.fg = this._activeBuffer.savedCurAttrData.fg, this._curAttrData.bg = this._activeBuffer.savedCurAttrData.bg;
            const t3 = this._curAttrData.extended.urlId;
            let i3 = this._activeBuffer.savedCurAttrData.extended;
            i3.urlId !== t3 && (i3 = i3.clone(), i3.urlId = 0), this._curAttrData.extended = i3, this._curAttrData.updateExtended();
            for (let e4 = 0; e4 < this._activeBuffer.savedCharsets.length; e4++) this._charsetService.setgCharset(e4, this._activeBuffer.savedCharsets[e4]);
            return this._charsetService.setgLevel(this._activeBuffer.savedGlevel), this._coreService.decPrivateModes.origin = this._activeBuffer.savedOriginMode, this._coreService.decPrivateModes.wraparound = this._activeBuffer.savedWraparoundMode, this._restrictCursor(), true;
          }
          setTitle(e3) {
            return this._windowTitle = e3, this._onTitleChange.fire(e3), true;
          }
          setIconName(e3) {
            return this._iconName = e3, true;
          }
          setOrReportIndexedColor(e3) {
            const t3 = [], i3 = e3.split(";");
            for (; i3.length > 1; ) {
              const e4 = i3.shift(), s3 = i3.shift();
              if (/^\d+$/.exec(e4)) {
                const i4 = parseInt(e4, 10);
                if (L(i4)) if ("?" === s3) t3.push({ type: 0, index: i4 });
                else {
                  const e5 = (0, S.parseColor)(s3);
                  e5 && t3.push({ type: 1, index: i4, color: e5 });
                }
              }
            }
            return t3.length && this._onColor.fire(t3), true;
          }
          setHyperlink(e3) {
            const t3 = e3.indexOf(";");
            if (-1 === t3) return true;
            const i3 = e3.slice(0, t3).trim(), s3 = e3.slice(t3 + 1);
            return s3 ? this._createHyperlink(i3, s3) : !i3.trim() && this._finishHyperlink();
          }
          _createHyperlink(e3, t3) {
            this._getCurrentLinkId() && this._finishHyperlink();
            const i3 = e3.split(":");
            let s3;
            const r3 = i3.findIndex((e4) => e4.startsWith("id="));
            return -1 !== r3 && (s3 = i3[r3].slice(3) || void 0), this._curAttrData.extended = this._curAttrData.extended.clone(), this._curAttrData.extended.urlId = this._oscLinkService.registerLink({ id: s3, uri: t3 }), this._curAttrData.updateExtended(), true;
          }
          _finishHyperlink() {
            return this._curAttrData.extended = this._curAttrData.extended.clone(), this._curAttrData.extended.urlId = 0, this._curAttrData.updateExtended(), true;
          }
          _setOrReportSpecialColor(e3, t3) {
            const i3 = e3.split(";");
            for (let e4 = 0; e4 < i3.length && !(t3 >= this._specialColors.length); ++e4, ++t3) if ("?" === i3[e4]) this._onColor.fire([{ type: 0, index: this._specialColors[t3] }]);
            else {
              const s3 = (0, S.parseColor)(i3[e4]);
              s3 && this._onColor.fire([{ type: 1, index: this._specialColors[t3], color: s3 }]);
            }
            return true;
          }
          setOrReportFgColor(e3) {
            return this._setOrReportSpecialColor(e3, 0);
          }
          setOrReportBgColor(e3) {
            return this._setOrReportSpecialColor(e3, 1);
          }
          setOrReportCursorColor(e3) {
            return this._setOrReportSpecialColor(e3, 2);
          }
          restoreIndexedColor(e3) {
            if (!e3) return this._onColor.fire([{ type: 2 }]), true;
            const t3 = [], i3 = e3.split(";");
            for (let e4 = 0; e4 < i3.length; ++e4) if (/^\d+$/.exec(i3[e4])) {
              const s3 = parseInt(i3[e4], 10);
              L(s3) && t3.push({ type: 2, index: s3 });
            }
            return t3.length && this._onColor.fire(t3), true;
          }
          restoreFgColor(e3) {
            return this._onColor.fire([{ type: 2, index: 256 }]), true;
          }
          restoreBgColor(e3) {
            return this._onColor.fire([{ type: 2, index: 257 }]), true;
          }
          restoreCursorColor(e3) {
            return this._onColor.fire([{ type: 2, index: 258 }]), true;
          }
          nextLine() {
            return this._activeBuffer.x = 0, this.index(), true;
          }
          keypadApplicationMode() {
            return this._logService.debug("Serial port requested application keypad."), this._coreService.decPrivateModes.applicationKeypad = true, this._onRequestSyncScrollBar.fire(), true;
          }
          keypadNumericMode() {
            return this._logService.debug("Switching back to normal keypad."), this._coreService.decPrivateModes.applicationKeypad = false, this._onRequestSyncScrollBar.fire(), true;
          }
          selectDefaultCharset() {
            return this._charsetService.setgLevel(0), this._charsetService.setgCharset(0, n2.DEFAULT_CHARSET), true;
          }
          selectCharset(e3) {
            return 2 !== e3.length ? (this.selectDefaultCharset(), true) : ("/" === e3[0] || this._charsetService.setgCharset(B[e3[0]], n2.CHARSETS[e3[1]] ?? n2.DEFAULT_CHARSET), true);
          }
          index() {
            return this._restrictCursor(), this._activeBuffer.y++, this._activeBuffer.y === this._activeBuffer.scrollBottom + 1 ? (this._activeBuffer.y--, this._bufferService.scroll(this._eraseAttrData())) : this._activeBuffer.y >= this._bufferService.rows && (this._activeBuffer.y = this._bufferService.rows - 1), this._restrictCursor(), true;
          }
          tabSet() {
            return this._activeBuffer.tabs[this._activeBuffer.x] = true, true;
          }
          reverseIndex() {
            if (this._restrictCursor(), this._activeBuffer.y === this._activeBuffer.scrollTop) {
              const e3 = this._activeBuffer.scrollBottom - this._activeBuffer.scrollTop;
              this._activeBuffer.lines.shiftElements(this._activeBuffer.ybase + this._activeBuffer.y, e3, 1), this._activeBuffer.lines.set(this._activeBuffer.ybase + this._activeBuffer.y, this._activeBuffer.getBlankLine(this._eraseAttrData())), this._dirtyRowTracker.markRangeDirty(this._activeBuffer.scrollTop, this._activeBuffer.scrollBottom);
            } else this._activeBuffer.y--, this._restrictCursor();
            return true;
          }
          fullReset() {
            return this._parser.reset(), this._onRequestReset.fire(), true;
          }
          reset() {
            this._curAttrData = _.DEFAULT_ATTR_DATA.clone(), this._eraseAttrDataInternal = _.DEFAULT_ATTR_DATA.clone();
          }
          _eraseAttrData() {
            return this._eraseAttrDataInternal.bg &= -67108864, this._eraseAttrDataInternal.bg |= 67108863 & this._curAttrData.bg, this._eraseAttrDataInternal;
          }
          setgLevel(e3) {
            return this._charsetService.setgLevel(e3), true;
          }
          screenAlignmentPattern() {
            const e3 = new u.CellData();
            e3.content = 1 << 22 | "E".charCodeAt(0), e3.fg = this._curAttrData.fg, e3.bg = this._curAttrData.bg, this._setCursor(0, 0);
            for (let t3 = 0; t3 < this._bufferService.rows; ++t3) {
              const i3 = this._activeBuffer.ybase + this._activeBuffer.y + t3;
              this._activeBuffer.setWrapped(i3, false), this._activeBuffer.lines.get(i3)?.fill(e3);
            }
            return this._dirtyRowTracker.markAllDirty(), this._setCursor(0, 0), true;
          }
          requestStatusString(e3, t3) {
            const i3 = this._bufferService.buffer, s3 = this._optionsService.rawOptions;
            return ((e4) => (this._coreService.triggerDataEvent(`\x1B${e4}\x1B\\`), true))('"q' === e3 ? `P1$r${this._curAttrData.isProtected() ? 1 : 0}"q` : '"p' === e3 ? 'P1$r61;1"p' : "r" === e3 ? `P1$r${i3.scrollTop + 1};${i3.scrollBottom + 1}r` : "m" === e3 ? `P1$r${this._sgrReport()}m` : " q" === e3 ? `P1$r${{ block: 2, underline: 4, bar: 6 }[s3.cursorStyle] - (s3.cursorBlink ? 1 : 0)} q` : "P0$r");
          }
          _sgrReport() {
            const e3 = this._curAttrData, t3 = e3.extended.clone();
            t3.urlId = 0;
            const i3 = [0];
            e3.isBold() && i3.push(1), e3.isDim() && i3.push(2), e3.isItalic() && i3.push(3), 268435456 & e3.fg && i3.push(t3.underlineStyle > 1 ? `4:${t3.underlineStyle}` : 4), e3.isBlink() && i3.push(5), e3.isInverse() && i3.push(7), e3.isInvisible() && i3.push(8), e3.isStrikethrough() && i3.push(9), e3.isOverline() && i3.push(53);
            for (const [s3, r3] of [[38, e3.fg], [48, e3.bg], [58, t3.underlineColor]]) switch (50331648 & r3) {
              case 16777216:
                i3.push(s3 - 8 + (7 & r3) + (8 & r3 ? 60 : 0));
                break;
              case 33554432:
                i3.push(`${s3}:5:${255 & r3}`);
                break;
              case 50331648:
                i3.push(`${s3}:2::${f.AttributeData.toColorRGB(16777215 & r3).join(":")}`);
            }
            return i3.join(";");
          }
          markRangeDirty(e3, t3) {
            this._dirtyRowTracker.markRangeDirty(e3, t3);
          }
          kittyKeyboardSet(e3) {
            if (!this._optionsService.rawOptions.vtExtensions?.kittyKeyboard) return true;
            const t3 = e3.params[0] || 0, i3 = e3.length > 1 && e3.params[1] || 1, s3 = this._coreService.kittyKeyboard;
            switch (i3) {
              case 1:
                s3.flags = t3;
                break;
              case 2:
                s3.flags |= t3;
                break;
              case 3:
                s3.flags &= ~t3;
            }
            return true;
          }
          kittyKeyboardQuery(e3) {
            if (!this._optionsService.rawOptions.vtExtensions?.kittyKeyboard) return true;
            const t3 = this._coreService.kittyKeyboard.flags;
            return this._coreService.triggerDataEvent(`\x1B[?${t3}u`), true;
          }
          kittyKeyboardPush(e3) {
            if (!this._optionsService.rawOptions.vtExtensions?.kittyKeyboard) return true;
            const t3 = e3.params[0] || 0, i3 = this._coreService.kittyKeyboard, s3 = this._bufferService.buffer === this._bufferService.buffers.alt ? i3.altStack : i3.mainStack;
            return s3.length >= 16 && s3.shift(), s3.push(i3.flags), i3.flags = t3, true;
          }
          kittyKeyboardPop(e3) {
            if (!this._optionsService.rawOptions.vtExtensions?.kittyKeyboard) return true;
            const t3 = Math.max(1, e3.params[0] || 1), i3 = this._coreService.kittyKeyboard, s3 = this._bufferService.buffer === this._bufferService.buffers.alt ? i3.altStack : i3.mainStack;
            for (let e4 = 0; e4 < t3 && s3.length > 0; e4++) i3.flags = s3.pop();
            return 0 === s3.length && t3 > 0 && (i3.flags = 0), true;
          }
        }
        t2.InputHandler = D;
        let T = class {
          constructor(e3) {
            this._bufferService = e3, this.clearRange();
          }
          clearRange() {
            this.start = this._bufferService.buffer.y, this.end = this._bufferService.buffer.y;
          }
          markDirty(e3) {
            e3 < this.start ? this.start = e3 : e3 > this.end && (this.end = e3);
          }
          markRangeDirty(e3, t3) {
            e3 > t3 && (E = e3, e3 = t3, t3 = E), e3 < this.start && (this.start = e3), t3 > this.end && (this.end = t3);
          }
          markAllDirty() {
            this.markRangeDirty(0, this._bufferService.rows - 1);
          }
        };
        function L(e3) {
          return 0 <= e3 && e3 < 256;
        }
        T = s2([r2(0, p.IBufferService)], T);
      }, 118(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.KITTY_PLACEHOLDER = void 0, t2.hasKittyPlaceholder = function(e3, i2, s2) {
          for (let r2 = i2; r2 < s2; ++r2) if (e3[r2] === t2.KITTY_PLACEHOLDER) return true;
          return false;
        }, t2.KITTY_PLACEHOLDER = 1109742;
      }, 4812(e2, t2) {
        function i2(e3) {
          return { dispose: e3 };
        }
        function s2(e3) {
          if (!e3) return e3;
          if (Array.isArray(e3)) {
            for (const t3 of e3) t3.dispose();
            return [];
          }
          return e3.dispose(), e3;
        }
        Object.defineProperty(t2, "__esModule", { value: true }), t2.MutableDisposable = t2.Disposable = t2.DisposableStore = void 0, t2.toDisposable = i2, t2.dispose = s2, t2.combinedDisposable = function(...e3) {
          return i2(() => s2(e3));
        };
        class r2 {
          constructor() {
            this._disposables = /* @__PURE__ */ new Set(), this._isDisposed = false;
          }
          get isDisposed() {
            return this._isDisposed;
          }
          add(e3) {
            return this._isDisposed ? e3.dispose() : this._disposables.add(e3), e3;
          }
          dispose() {
            if (!this._isDisposed) {
              this._isDisposed = true;
              for (const e3 of this._disposables) e3.dispose();
              this._disposables.clear();
            }
          }
          clear() {
            for (const e3 of this._disposables) e3.dispose();
            this._disposables.clear();
          }
        }
        t2.DisposableStore = r2;
        class n2 {
          constructor() {
            this._store = new r2();
          }
          dispose() {
            this._store.dispose();
          }
          _register(e3) {
            return this._store.add(e3);
          }
        }
        t2.Disposable = n2, n2.None = Object.freeze({ dispose() {
        } }), t2.MutableDisposable = class {
          constructor() {
            this._isDisposed = false;
          }
          get value() {
            return this._isDisposed ? void 0 : this._value;
          }
          set value(e3) {
            this._isDisposed || e3 === this._value || (this._value?.dispose(), this._value = e3);
          }
          clear() {
            this.value = void 0;
          }
          dispose() {
            this._isDisposed = true, this._value?.dispose(), this._value = void 0;
          }
        };
      }, 701(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.isChromeOS = t2.isLinux = t2.isWindows = t2.isMac = t2.isSafari = t2.isLegacyEdge = t2.isChrome = t2.isFirefox = t2.isNode = void 0, t2.getZoomFactor = function(e3) {
          return 1;
        }, t2.getSafariVersion = function() {
          if (!t2.isSafari) return 0;
          const e3 = i2.match(/Version\/(\d+)/);
          return null === e3 || e3.length < 2 ? 0 : parseInt(e3[1], 10);
        }, t2.isNode = !("undefined" == typeof process || !("title" in process) || "undefined" != typeof navigator && !navigator.userAgent.startsWith("Node.js/"));
        const i2 = t2.isNode ? "node" : navigator.userAgent, s2 = t2.isNode ? "node" : navigator.platform;
        t2.isFirefox = i2.includes("Firefox"), t2.isChrome = i2.includes("Chrome"), t2.isLegacyEdge = i2.includes("Edge"), t2.isSafari = /^((?!chrome|android).)*safari/i.test(i2), t2.isMac = ["Macintosh", "MacIntel", "MacPPC", "Mac68K"].includes(s2), t2.isWindows = ["Windows", "Win16", "Win32", "WinCE"].includes(s2), t2.isLinux = s2.indexOf("Linux") >= 0, t2.isChromeOS = /\bCrOS\b/.test(i2);
      }, 4220(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.LimitedStringBuilder = t2.StringBuilder = void 0;
        class i2 {
          constructor() {
            this._chunks = [], this._length = 0;
          }
          get length() {
            return this._length;
          }
          reset() {
            this._chunks.length = 0, this._length = 0;
          }
          append(e3) {
            this._chunks.push(e3), this._length += e3.length;
          }
          toString() {
            return this._chunks.join("");
          }
        }
        t2.StringBuilder = i2, t2.LimitedStringBuilder = class {
          constructor(e3) {
            this._limit = e3, this._builder = new i2();
          }
          get length() {
            return this._builder.length;
          }
          get limit() {
            return this._limit;
          }
          reset() {
            this._builder.reset();
          }
          append(e3) {
            return this._builder.append(e3), this._builder.length > this._limit && (this._builder.reset(), true);
          }
          toString() {
            return this._builder.toString();
          }
        };
      }, 6168(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.DebouncedIdleTask = t2.IdleTaskQueue = t2.PriorityTaskQueue = void 0;
        class i2 {
          constructor(e3) {
            this._tasks = [], this._i = 0, this._logService = e3;
          }
          enqueue(e3) {
            this._tasks.push(e3), this._start();
          }
          flush() {
            for (; this._i < this._tasks.length; ) this._tasks[this._i]() || this._i++;
            this.clear();
          }
          clear() {
            this._idleCallback && (this._cancelCallback(this._idleCallback), this._idleCallback = void 0), this._i = 0, this._tasks.length = 0;
          }
          _start() {
            this._idleCallback || (this._idleCallback = this._requestCallback(this._process.bind(this)));
          }
          _process(e3) {
            let t3;
            this._idleCallback = void 0;
            let i3, s3 = 0, r2 = e3.timeRemaining();
            for (; this._i < this._tasks.length; ) {
              if (t3 = performance.now(), this._tasks[this._i]() || this._i++, t3 = Math.max(1, performance.now() - t3), s3 = Math.max(t3, s3), i3 = e3.timeRemaining(), 1.5 * s3 > i3) return r2 - t3 < -20 && this._logService.warn(`task queue exceeded allotted deadline by ${Math.abs(Math.round(r2 - t3))}ms`), void this._start();
              r2 = i3;
            }
            this.clear();
          }
        }
        class s2 extends i2 {
          _requestCallback(e3) {
            return setTimeout(() => e3(this._createDeadline(16)));
          }
          _cancelCallback(e3) {
            clearTimeout(e3);
          }
          _createDeadline(e3) {
            const t3 = performance.now() + e3;
            return { timeRemaining: () => Math.max(0, t3 - performance.now()) };
          }
        }
        t2.PriorityTaskQueue = s2, t2.IdleTaskQueue = "requestIdleCallback" in globalThis ? class extends i2 {
          _requestCallback(e3) {
            return requestIdleCallback(e3);
          }
          _cancelCallback(e3) {
            cancelIdleCallback(e3);
          }
        } : s2, t2.DebouncedIdleTask = class {
          constructor(e3) {
            this._queue = new t2.IdleTaskQueue(e3);
          }
          set(e3) {
            this._queue.clear(), this._queue.enqueue(e3);
          }
          flush() {
            this._queue.flush();
          }
          dispose() {
            this._queue.clear();
          }
        };
      }, 7804(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.XTERM_VERSION = void 0, t2.XTERM_VERSION = "6.0.0";
      }, 5882(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.updateWindowsModeWrappedState = function(e3) {
          const t3 = e3.buffer.lines.get(e3.buffer.ybase + e3.buffer.y - 1), i3 = t3?.get(e3.cols - 1);
          i3 && e3.buffer.setWrapped(e3.buffer.ybase + e3.buffer.y, i3[s2.CHAR_DATA_CODE_INDEX] !== s2.NULL_CELL_CODE && i3[s2.CHAR_DATA_CODE_INDEX] !== s2.WHITESPACE_CELL_CODE);
        };
        const s2 = i2(8938);
      }, 5451(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.ExtendedAttrs = t2.AttributeData = void 0;
        class i2 {
          constructor() {
            this.fg = 0, this.bg = 0, this.extended = new s2();
          }
          static toColorRGB(e3) {
            return [e3 >>> 16 & 255, e3 >>> 8 & 255, 255 & e3];
          }
          static fromColorRGB(e3) {
            return (255 & e3[0]) << 16 | (255 & e3[1]) << 8 | 255 & e3[2];
          }
          clone() {
            const e3 = new i2();
            return e3.fg = this.fg, e3.bg = this.bg, e3.extended = this.extended.clone(), e3;
          }
          isInverse() {
            return 67108864 & this.fg;
          }
          isBold() {
            return 134217728 & this.fg;
          }
          isUnderline() {
            return this.hasExtendedAttrs() && 0 !== this.extended.underlineStyle ? 1 : 268435456 & this.fg;
          }
          isBlink() {
            return 536870912 & this.fg;
          }
          isInvisible() {
            return 1073741824 & this.fg;
          }
          isItalic() {
            return 67108864 & this.bg;
          }
          isDim() {
            return 134217728 & this.bg;
          }
          isStrikethrough() {
            return 2147483648 & this.fg;
          }
          isProtected() {
            return 536870912 & this.bg;
          }
          isOverline() {
            return 1073741824 & this.bg;
          }
          getFgColorMode() {
            return 50331648 & this.fg;
          }
          getBgColorMode() {
            return 50331648 & this.bg;
          }
          isFgRGB() {
            return !(50331648 & ~this.fg);
          }
          isBgRGB() {
            return !(50331648 & ~this.bg);
          }
          isFgPalette() {
            return 16777216 == (50331648 & this.fg) || 33554432 == (50331648 & this.fg);
          }
          isBgPalette() {
            return 16777216 == (50331648 & this.bg) || 33554432 == (50331648 & this.bg);
          }
          isFgDefault() {
            return !(50331648 & this.fg);
          }
          isBgDefault() {
            return !(50331648 & this.bg);
          }
          isAttributeDefault() {
            return 0 === this.fg && 0 === this.bg;
          }
          getFgColor() {
            switch (50331648 & this.fg) {
              case 16777216:
              case 33554432:
                return 255 & this.fg;
              case 50331648:
                return 16777215 & this.fg;
              default:
                return -1;
            }
          }
          getBgColor() {
            switch (50331648 & this.bg) {
              case 16777216:
              case 33554432:
                return 255 & this.bg;
              case 50331648:
                return 16777215 & this.bg;
              default:
                return -1;
            }
          }
          hasExtendedAttrs() {
            return 268435456 & this.bg;
          }
          updateExtended() {
            this.extended.isEmpty() ? this.bg &= -268435457 : this.bg |= 268435456;
          }
          getUnderlineColor() {
            if (268435456 & this.bg && ~this.extended.underlineColor) switch (50331648 & this.extended.underlineColor) {
              case 16777216:
              case 33554432:
                return 255 & this.extended.underlineColor;
              case 50331648:
                return 16777215 & this.extended.underlineColor;
              default:
                return this.getFgColor();
            }
            return this.getFgColor();
          }
          getUnderlineColorMode() {
            return 268435456 & this.bg && ~this.extended.underlineColor ? 50331648 & this.extended.underlineColor : this.getFgColorMode();
          }
          isUnderlineColorRGB() {
            return 268435456 & this.bg && ~this.extended.underlineColor ? !(50331648 & ~this.extended.underlineColor) : this.isFgRGB();
          }
          isUnderlineColorPalette() {
            return 268435456 & this.bg && ~this.extended.underlineColor ? 16777216 == (50331648 & this.extended.underlineColor) || 33554432 == (50331648 & this.extended.underlineColor) : this.isFgPalette();
          }
          isUnderlineColorDefault() {
            return 268435456 & this.bg && ~this.extended.underlineColor ? !(50331648 & this.extended.underlineColor) : this.isFgDefault();
          }
          getUnderlineStyle() {
            return 268435456 & this.fg ? 268435456 & this.bg ? this.extended.underlineStyle : 1 : 0;
          }
          getUnderlineVariantOffset() {
            return this.extended.underlineVariantOffset;
          }
        }
        t2.AttributeData = i2;
        class s2 {
          get ext() {
            return this._urlId ? -469762049 & this._ext | this.underlineStyle << 26 : this._ext;
          }
          set ext(e3) {
            this._ext = e3;
          }
          get underlineStyle() {
            return this._urlId ? 5 : (469762048 & this._ext) >> 26;
          }
          set underlineStyle(e3) {
            this._ext &= -469762049, this._ext |= e3 << 26 & 469762048;
          }
          get underlineColor() {
            return 67108863 & this._ext;
          }
          set underlineColor(e3) {
            this._ext &= -67108864, this._ext |= 67108863 & (-1 === e3 ? 0 : e3);
          }
          get urlId() {
            return this._urlId;
          }
          set urlId(e3) {
            this._urlId = e3;
          }
          get underlineVariantOffset() {
            const e3 = (3758096384 & this._ext) >> 29;
            return e3 < 0 ? 4294967288 ^ e3 : e3;
          }
          set underlineVariantOffset(e3) {
            this._ext &= 536870911, this._ext |= e3 << 29 & 3758096384;
          }
          constructor(e3 = 0, t3 = 0) {
            this._ext = 0, this._urlId = 0, this._ext = e3, this._urlId = t3;
          }
          clone() {
            return new s2(this._ext, this._urlId);
          }
          isEmpty() {
            return 0 === this.underlineStyle && 0 === this._urlId && void 0 === this.payload;
          }
        }
        t2.ExtendedAttrs = s2;
      }, 1073(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.Buffer = t2.MAX_BUFFER_SIZE = void 0;
        const s2 = i2(5639), r2 = i2(4812), n2 = i2(6168), a = i2(5451), o = i2(6107), h = i2(732), c2 = i2(3055), l = i2(8938), _ = i2(8158), d = i2(6760);
        t2.MAX_BUFFER_SIZE = 4294967295;
        class u extends r2.Disposable {
          constructor(e3, t3, i3, a2) {
            super(), this._hasScrollback = e3, this._optionsService = t3, this._bufferService = i3, this._logService = a2, this.ydisp = 0, this.ybase = 0, this.y = 0, this.x = 0, this.tabs = [], this.savedY = 0, this.savedX = 0, this.savedCurAttrData = o.DEFAULT_ATTR_DATA.clone(), this.savedCharset = d.DEFAULT_CHARSET, this.savedCharsets = [], this.savedGlevel = 0, this.savedOriginMode = false, this.savedWraparoundMode = true, this.markers = [], this._nullCell = c2.CellData.fromCharData([0, l.NULL_CELL_CHAR, l.NULL_CELL_WIDTH, l.NULL_CELL_CODE]), this._whitespaceCell = c2.CellData.fromCharData([0, l.WHITESPACE_CELL_CHAR, l.WHITESPACE_CELL_WIDTH, l.WHITESPACE_CELL_CODE]), this._isClearing = false, this._memoryCleanupPosition = 0, this._cols = this._bufferService.cols, this._rows = this._bufferService.rows, this.lines = new s2.CircularList(this._getCorrectBufferLength(this._rows)), this.scrollTop = 0, this.scrollBottom = this._rows - 1, this.setupTabStops(), this._memoryCleanupQueue = new n2.IdleTaskQueue(this._logService), this._register((0, r2.toDisposable)(() => this._memoryCleanupQueue.clear())), this._register((0, r2.toDisposable)(() => this.clearAllMarkers()));
          }
          getNullCell(e3) {
            return e3 ? (this._nullCell.fg = e3.fg, this._nullCell.bg = e3.bg, this._nullCell.extended = e3.extended) : (this._nullCell.fg = 0, this._nullCell.bg = 0, this._nullCell.extended = new a.ExtendedAttrs()), this._nullCell;
          }
          getWhitespaceCell(e3) {
            return e3 ? (this._whitespaceCell.fg = e3.fg, this._whitespaceCell.bg = e3.bg, this._whitespaceCell.extended = e3.extended) : (this._whitespaceCell.fg = 0, this._whitespaceCell.bg = 0, this._whitespaceCell.extended = new a.ExtendedAttrs()), this._whitespaceCell;
          }
          getBlankLine(e3, t3) {
            return new o.BufferLine(this._bufferService.cols, this.getNullCell(e3), t3);
          }
          get hasScrollback() {
            return this._hasScrollback && this.lines.maxLength > this._rows;
          }
          get isCursorInViewport() {
            const e3 = this.ybase + this.y - this.ydisp;
            return e3 >= 0 && e3 < this._rows;
          }
          _getCorrectBufferLength(e3) {
            if (!this._hasScrollback) return e3;
            const i3 = e3 + this._optionsService.rawOptions.scrollback;
            return i3 > t2.MAX_BUFFER_SIZE ? t2.MAX_BUFFER_SIZE : i3;
          }
          setWrapped(e3, t3) {
            const i3 = this.lines.get(e3);
            i3 && (i3._isWrapped = t3);
          }
          fillViewportRows(e3) {
            if (0 === this.lines.length) {
              e3 ??= o.DEFAULT_ATTR_DATA;
              let t3 = this._rows;
              for (; t3--; ) this.lines.push(this.getBlankLine(e3));
            }
          }
          clear() {
            this.ydisp = 0, this.ybase = 0, this.y = 0, this.x = 0, this.lines = new s2.CircularList(this._getCorrectBufferLength(this._rows)), this.scrollTop = 0, this.scrollBottom = this._rows - 1, this.setupTabStops();
          }
          resize(e3, t3) {
            const i3 = this.getNullCell(o.DEFAULT_ATTR_DATA);
            let s3 = 0;
            const r3 = this._getCorrectBufferLength(t3);
            if ((r3 > this.lines.maxLength || 0 === this.lines.length) && (this.lines.maxLength = r3), this.lines.length > 0) {
              if (this._cols < e3) for (let t4 = 0; t4 < this.lines.length; t4++) s3 += +this.lines.get(t4).resize(e3, i3);
              let n3 = 0;
              if (this._rows < t3) for (let s4 = this._rows; s4 < t3; s4++) this.lines.length < t3 + this.ybase && (void 0 !== this._optionsService.rawOptions.windowsPty.backend || void 0 !== this._optionsService.rawOptions.windowsPty.buildNumber ? this.lines.push(new o.BufferLine(e3, i3, false)) : this.ybase > 0 && this.lines.length <= this.ybase + this.y + n3 + 1 ? (this.ybase--, n3++, this.ydisp > 0 && this.ydisp--) : this.lines.push(new o.BufferLine(e3, i3, false)));
              else for (let e4 = this._rows; e4 > t3; e4--) this.lines.length > t3 + this.ybase && (this.lines.length > this.ybase + this.y + 1 ? this.lines.pop() : (this.ybase++, this.ydisp++));
              if (r3 < this.lines.maxLength) {
                const e4 = this.lines.length - r3;
                e4 > 0 && (this.lines.trimStart(e4), this.ybase = Math.max(this.ybase - e4, 0), this.ydisp = Math.max(this.ydisp - e4, 0), this.savedY = Math.max(this.savedY - e4, 0)), this.lines.maxLength = r3;
              }
              this.x = Math.min(this.x, e3 - 1), this.y = Math.min(this.y, t3 - 1), n3 && (this.y += n3), this.savedX = Math.min(this.savedX, e3 - 1), this.scrollTop = 0;
            }
            if (this.scrollBottom = t3 - 1, this._isReflowEnabled) {
              if (this._reflow(e3, t3), this._cols > e3) for (let t4 = 0; t4 < this.lines.length; t4++) s3 += +this.lines.get(t4).resize(e3, i3);
              for (let e4 = 0; e4 < this.ybase; e4++) this.lines.get(e4)?.compact();
            }
            if (this._cols = e3, this._rows = t3, this.lines.length > 0) {
              const e4 = Math.max(0, this.lines.length - this.ybase - 1);
              this.y = Math.min(this.y, e4);
            }
            this._memoryCleanupQueue.clear(), s3 > 0.1 * this.lines.length && (this._memoryCleanupPosition = 0, this._memoryCleanupQueue.enqueue(() => this._batchedMemoryCleanup()));
          }
          _batchedMemoryCleanup() {
            let e3 = true;
            this._memoryCleanupPosition >= this.lines.length && (this._memoryCleanupPosition = 0, e3 = false);
            let t3 = 0;
            for (; this._memoryCleanupPosition < this.lines.length; ) if (t3 += this.lines.get(this._memoryCleanupPosition++).cleanupMemory(), t3 > 100) return true;
            return e3;
          }
          get _isReflowEnabled() {
            const e3 = this._optionsService.rawOptions.windowsPty;
            return e3 && e3.buildNumber ? this._hasScrollback && "conpty" === e3.backend && e3.buildNumber >= 21376 : this._hasScrollback;
          }
          _reflow(e3, t3) {
            this._cols !== e3 && (e3 > this._cols ? this._reflowLarger(e3, t3) : this._reflowSmaller(e3, t3));
          }
          _reflowLarger(e3, t3) {
            const i3 = this._optionsService.rawOptions.reflowCursorLine, s3 = (0, h.reflowLargerGetLinesToRemove)(this.lines, this._cols, e3, this.ybase + this.y, this.getNullCell(o.DEFAULT_ATTR_DATA), i3);
            if (s3.length > 0) {
              const i4 = (0, h.reflowLargerCreateNewLayout)(this.lines, s3);
              (0, h.reflowLargerApplyNewLayout)(this.lines, i4.layout), this._reflowLargerAdjustViewport(e3, t3, i4.countRemoved);
            }
          }
          _reflowLargerAdjustViewport(e3, t3, i3) {
            const s3 = this.getNullCell(o.DEFAULT_ATTR_DATA);
            let r3 = i3;
            for (; r3-- > 0; ) 0 === this.ybase ? (this.y > 0 && this.y--, this.lines.length < t3 && this.lines.push(new o.BufferLine(e3, s3, false))) : (this.ydisp === this.ybase && this.ydisp--, this.ybase--);
            this.savedY = Math.max(this.savedY - i3, 0);
          }
          _reflowSmaller(e3, t3) {
            const i3 = this._optionsService.rawOptions.reflowCursorLine, s3 = this.getNullCell(o.DEFAULT_ATTR_DATA), r3 = [];
            let n3 = 0;
            for (let a2 = this.lines.length - 1; a2 >= 0; a2--) {
              let c3 = this.lines.get(a2);
              if (!c3 || !c3.isWrapped && c3.getTrimmedLength() <= e3) continue;
              const l2 = [c3];
              for (; c3.isWrapped && a2 > 0; ) c3 = this.lines.get(--a2), l2.unshift(c3);
              if (!i3) {
                const e4 = this.ybase + this.y;
                if (e4 >= a2 && e4 < a2 + l2.length) continue;
              }
              const _2 = l2[l2.length - 1].getTrimmedLength(), d2 = (0, h.reflowSmallerGetNewLineLengths)(l2, this._cols, e3), u2 = d2.length - l2.length;
              let f;
              f = 0 === this.ybase && this.y !== this.lines.length - 1 ? Math.max(0, this.y - this.lines.maxLength + u2) : Math.max(0, this.lines.length - this.lines.maxLength + u2);
              const p = [];
              for (let e4 = 0; e4 < u2; e4++) {
                const e5 = this.getBlankLine(o.DEFAULT_ATTR_DATA, true);
                p.push(e5);
              }
              p.length > 0 && (r3.push({ start: a2 + l2.length + n3, newLines: p }), n3 += p.length), l2.push(...p);
              let g = d2.length - 1, v = d2[g];
              0 === v && (g--, v = d2[g]);
              let m = l2.length - u2 - 1, b = _2;
              for (; m >= 0; ) {
                const e4 = Math.min(b, v);
                if (void 0 === l2[g]) break;
                if (l2[g].copyCellsFrom(l2[m], b - e4, v - e4, e4, true), v -= e4, 0 === v && (g--, v = d2[g]), b -= e4, 0 === b) {
                  m--;
                  const e5 = Math.max(m, 0);
                  b = (0, h.getWrappedLineTrimmedLength)(l2, e5, this._cols);
                }
              }
              for (let t4 = 0; t4 < l2.length; t4++) d2[t4] < e3 && l2[t4].setCell(d2[t4], s3);
              let S = u2 - f;
              for (; S-- > 0; ) 0 === this.ybase && this.y < t3 - 1 ? (this.y++, this.lines.pop()) : this.ybase < Math.min(this.lines.maxLength, this.lines.length + n3) - t3 && (this.ybase === this.ydisp && this.ydisp++, this.ybase++);
              this.savedY = Math.min(this.savedY + u2, this.ybase + t3 - 1);
            }
            if (r3.length > 0) {
              const e4 = [], t4 = [];
              for (let e5 = 0; e5 < this.lines.length; e5++) t4.push(this.lines.get(e5));
              const i4 = this.lines.length;
              let s4 = i4 - 1, a2 = 0, o2 = r3[a2];
              this.lines.length = Math.min(this.lines.maxLength, this.lines.length + n3);
              let h2 = 0;
              for (let c4 = Math.min(this.lines.maxLength - 1, i4 + n3 - 1); c4 >= 0; c4--) if (o2 && o2.start > s4 + h2) {
                for (let e5 = o2.newLines.length - 1; e5 >= 0 && c4 >= 0; e5--) this.lines.set(c4--, o2.newLines[e5]);
                c4++, e4.push({ index: s4 + 1, amount: o2.newLines.length }), h2 += o2.newLines.length, o2 = r3[++a2];
              } else this.lines.set(c4, t4[s4--]);
              let c3 = 0;
              for (let t5 = e4.length - 1; t5 >= 0; t5--) e4[t5].index += c3, this.lines.onInsertEmitter.fire(e4[t5]), c3 += e4[t5].amount;
              const l2 = Math.max(0, i4 + n3 - this.lines.maxLength);
              l2 > 0 && this.lines.onTrimEmitter.fire(l2);
            }
          }
          translateBufferLineToString(e3, t3, i3 = 0, s3) {
            const r3 = this.lines.get(e3);
            return r3 ? r3.translateToString(t3, i3, s3) : "";
          }
          getWrappedRangeForLine(e3) {
            let t3 = e3, i3 = e3;
            for (; t3 > 0 && this.lines.get(t3).isWrapped; ) t3--;
            for (; i3 + 1 < this.lines.length && this.lines.get(i3 + 1).isWrapped; ) i3++;
            return { first: t3, last: i3 };
          }
          setupTabStops(e3) {
            for (null != e3 ? this.tabs[e3] || (e3 = this.prevStop(e3)) : (this.tabs = [], e3 = 0); e3 < this._cols; e3 += this._optionsService.rawOptions.tabStopWidth) this.tabs[e3] = true;
          }
          prevStop(e3) {
            for (e3 ??= this.x; !this.tabs[--e3] && e3 > 0; ) ;
            return e3 >= this._cols ? this._cols - 1 : e3 < 0 ? 0 : e3;
          }
          nextStop(e3) {
            for (e3 ??= this.x; !this.tabs[++e3] && e3 < this._cols; ) ;
            return e3 >= this._cols ? this._cols - 1 : e3 < 0 ? 0 : e3;
          }
          clearMarkers(e3) {
            this._isClearing = true;
            for (let t3 = 0; t3 < this.markers.length; t3++) this.markers[t3].line === e3 && (this.markers[t3].dispose(), this.markers.splice(t3--, 1));
            this._isClearing = false;
          }
          clearAllMarkers() {
            this._isClearing = true;
            for (let e3 = 0; e3 < this.markers.length; e3++) this.markers[e3].dispose();
            this.markers.length = 0, this._isClearing = false;
          }
          addMarker(e3, t3) {
            const i3 = new _.Marker(e3);
            return this.markers.push(i3), i3.register(this.lines.onTrim((e4) => {
              i3.line -= e4, i3.line < 0 && i3.dispose();
            })), i3.register(this.lines.onInsert((e4) => {
              i3.line >= e4.index && (i3.line += e4.amount);
            })), i3.register(this.lines.onDelete((e4) => {
              i3.line >= e4.index && i3.line < e4.index + e4.amount && (t3 && e4.reflow ? i3.line = e4.index - 1 : i3.dispose()), i3.line > e4.index && (i3.line -= e4.amount);
            })), i3.register(i3.onDispose(() => this._removeMarker(i3))), i3;
          }
          _removeMarker(e3) {
            this._isClearing || this.markers.splice(this.markers.indexOf(e3), 1);
          }
        }
        t2.Buffer = u;
      }, 6107(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.BufferLine = t2.DEFAULT_ATTR_DATA = void 0, t2.writeAsciiCells = function(e3, t3, i3, s3, r3, n3, a2) {
          let o2 = s3;
          for (; o2 < r3; o2++) {
            const s4 = i3[o2];
            if (s4 < 32 || s4 > 126) break;
            e3[t3] = s4 | l, e3[t3 + 1] = n3, e3[t3 + 2] = a2, t3 += 3;
          }
          return o2 - s3;
        };
        const s2 = i2(5451), r2 = i2(3055), n2 = i2(8938), a = i2(726), o = i2(7566), h = i2(2008);
        t2.DEFAULT_ATTR_DATA = Object.freeze(new s2.AttributeData());
        const c2 = new Uint32Array(0), l = n2.NULL_CELL_WIDTH << 22;
        class _ {
          constructor(e3) {
            this._start = e3, this._values = [];
          }
          get(e3) {
            return this._values[e3 - this._start];
          }
          set(e3, t3) {
            this._values[e3 - this._start] = t3;
          }
          trim(e3) {
            let t3 = false;
            for (const i3 of Object.keys(this._values)) {
              const s3 = Number(i3);
              this._start + s3 >= e3 ? delete this._values[s3] : t3 = true;
            }
            return t3 ? this : void 0;
          }
        }
        let d = 0;
        const u = new r2.CellData(), f = t2.DEFAULT_ATTR_DATA.extended.clone(), p = new Uint32Array(64);
        function g(e3) {
          const t3 = 4096;
          if (e3.length <= t3) return String.fromCharCode.apply(null, e3);
          let i3 = "";
          for (let s3 = 0; s3 < e3.length; s3 += t3) i3 += String.fromCharCode(...e3.slice(s3, s3 + t3));
          return i3;
        }
        const v = [], m = [];
        class b {
          get isWrapped() {
            return this._isWrapped;
          }
          constructor(e3, t3, i3 = false) {
            if (this._compactChars = null, this._compactAttrIdx = null, this._compactPalette = null, this._compactFg = 0, this._compactBg = 0, this._combined = void 0, this._extendedAttrs = void 0, this._cacheValid = false, this._cache = "", this._cacheTrimmed = false, this.length = e3, this._data = 0 === e3 ? c2 : new Uint32Array(3 * e3), e3 > 0) {
              const i4 = t3 ?? r2.CellData.fromCharData([0, n2.NULL_CELL_CHAR, n2.NULL_CELL_WIDTH, n2.NULL_CELL_CODE]);
              for (let t4 = (0, h.fillCells)(this, 0, e3, i4); t4 < e3; ++t4) this.setCell(t4, i4);
            }
            this._isWrapped = i3;
          }
          compact() {
            if (null !== this._compactChars) {
              const e4 = Math.min(this.length, this._compactChars.length);
              return 0 === e4 ? (this._compactChars = null, this._compactAttrIdx = null, this._compactPalette = null, this._compactFg = 0, this._compactBg = 0) : null !== this._compactAttrIdx && this._compactAttrIdx.byteLength < this._compactAttrIdx.buffer.byteLength && (this._compactAttrIdx = new Uint8Array(this._compactAttrIdx.subarray(0, e4))), this._cache = "", void (this._cacheValid = false);
            }
            const e3 = Math.min(this.length, this._data.length / 3 | 0);
            let t3 = e3 - 1;
            if (o.isFastPathOn) t3 = (0, h.lastUsedCell)(this._data, e3);
            else for (; t3 >= 0; ) {
              const e4 = 3 * t3;
              if (this._data[e4 + 0] !== l || 0 !== this._data[e4 + 1] || 0 !== this._data[e4 + 2]) break;
              t3--;
            }
            const i3 = t3 + 1;
            if (0 === i3) this._data = c2, this._combined = void 0, this._extendedAttrs = void 0;
            else {
              const e4 = 3 * t3;
              let s3 = (-65536 & this._data[e4 + 0]) === l && !(268435456 & this._data[e4 + 2]), r3 = 0;
              if (s3) {
                if (r3 = (0, h.packUniform)(this, i3, c2), r3 === i3) return;
                s3 = (-65536 & this._data[3 * r3]) === l;
              }
              let n3 = false, a2 = 0, _2 = -1, d2 = 0, u2 = 0, f2 = 0;
              for (let e5 = s3 ? 0 : i3; e5 < i3; e5++) {
                const t4 = 3 * e5, c3 = this._data[t4 + 0], g2 = this._data[t4 + 2];
                if (268435456 & g2 || (-65536 & c3) !== l) {
                  s3 = false;
                  break;
                }
                65280 & c3 && (n3 = true);
                const v2 = this._data[t4 + 1];
                if (_2 < 0 || v2 !== u2 || g2 !== f2) {
                  let t5 = -1;
                  for (let e6 = 0; e6 < a2; e6++) {
                    const i4 = 2 * e6;
                    if (p[i4] === v2 && p[i4 + 1] === g2) {
                      t5 = e6;
                      break;
                    }
                  }
                  if (t5 < 0) {
                    if (32 === a2) {
                      s3 = false;
                      break;
                    }
                    t5 = a2++, p[2 * t5] = v2, p[2 * t5 + 1] = g2;
                  }
                  d2 = 0 === d2 ? e5 : -1, _2 = t5, u2 = v2, f2 = g2;
                }
                if (o.isFastPathOn) {
                  const t5 = 0 === e5 && r3 ? r3 : (0, h.sameStyleEnd)(this._data, 0 | e5, 0 | i3);
                  (0, h.recordStyle)(e5, t5, _2), e5 = t5 - 1, n3 = n3 || (0, h.isWideRun)();
                }
              }
              if (s3 && 2 * ((n3 ? 2 * i3 : i3) + (a2 > 1 ? i3 + 8 * a2 : 0)) <= this._data.byteLength) {
                const e5 = (0, h.packedText)(this._data, i3, n3), t4 = d2 > 0 && i3 <= 256;
                if (null !== e5) this._compactChars = e5, this._compactAttrIdx = a2 > 1 ? (0, h.compactIndices)(i3) : null, this._compactPalette = a2 > 1 ? (0, h.compactPalette)(p, a2) : null, this._compactFg = a2 > 1 ? 0 : p[0], this._compactBg = a2 > 1 ? 0 : p[1];
                else if (1 === a2 || t4) {
                  const e6 = new Array(i3);
                  for (let t5 = 0; t5 < i3; t5++) e6[t5] = 65535 & this._data[3 * t5 + 0];
                  this._compactChars = g(e6), this._compactAttrIdx = t4 ? (function(e7, t5) {
                    const i4 = e7 + 31 * t5 & 255, s4 = v[i4];
                    if (s4 && s4.length === e7 && 0 === s4[t5 - 1] && 1 === s4[t5]) return s4;
                    const r4 = new Uint8Array(e7).fill(1, t5);
                    return v[i4] = r4, r4;
                  })(i3, d2) : null, this._compactPalette = t4 ? (function() {
                    const e7 = 63 & (p[0] ^ p[2]), t5 = m[e7];
                    if (t5 && t5[0] === p[0] && t5[1] === p[1] && t5[2] === p[2] && t5[3] === p[3]) return t5;
                    const i4 = p.slice(0, 4);
                    return m[e7] = i4, i4;
                  })() : null, this._compactFg = t4 ? 0 : p[0], this._compactBg = t4 ? 0 : p[1];
                } else {
                  const e6 = new Array(i3), t5 = new Uint8Array(i3), s4 = p.slice(0, 2 * a2);
                  let r4 = 0, n4 = s4[0], o2 = s4[1];
                  for (let h2 = 0; h2 < i3; h2++) {
                    const i4 = 3 * h2;
                    e6[h2] = 65535 & this._data[i4 + 0];
                    const c3 = this._data[i4 + 1], l2 = this._data[i4 + 2];
                    if (c3 !== n4 || l2 !== o2) for (let e7 = 0; e7 < a2; e7++) {
                      const t6 = 2 * e7;
                      if (s4[t6] === c3 && s4[t6 + 1] === l2) {
                        r4 = e7, n4 = c3, o2 = l2;
                        break;
                      }
                    }
                    t5[h2] = r4;
                  }
                  this._compactChars = g(e6), this._compactAttrIdx = t5, this._compactPalette = s4, this._compactFg = 0, this._compactBg = 0;
                }
                this._data = c2, this._combined = void 0, this._extendedAttrs = void 0;
              } else 3 * i3 < this._data.length && 4 * i3 <= 3 * this.length && (this._data = this._data.slice(0, 3 * i3));
            }
            this._cache = "", this._cacheValid = false;
          }
          _getCompactFg(e3) {
            return null !== this._compactAttrIdx ? this._compactPalette[2 * this._compactAttrIdx[e3]] : this._compactFg;
          }
          _getCompactBg(e3) {
            return null !== this._compactAttrIdx ? this._compactPalette[2 * this._compactAttrIdx[e3] + 1] : this._compactBg;
          }
          _ensureUnpacked() {
            const e3 = 3 * this.length;
            if (null !== this._compactChars) {
              const t4 = new Uint32Array(e3), i3 = this._compactChars, s3 = this._compactAttrIdx, r3 = this._compactPalette, n3 = Math.min(this.length, i3.length);
              if (null !== s3 && null !== r3) for (let e4 = 0; e4 < n3; e4++) {
                const n4 = 3 * e4, a2 = 2 * s3[e4];
                t4[n4 + 0] = l | i3.charCodeAt(e4), t4[n4 + 1] = r3[a2], t4[n4 + 2] = r3[a2 + 1];
              }
              else {
                const e4 = this._compactFg, s4 = this._compactBg;
                for (let r4 = 0; r4 < n3; r4++) {
                  const n4 = 3 * r4;
                  t4[n4 + 0] = l | i3.charCodeAt(r4), t4[n4 + 1] = e4, t4[n4 + 2] = s4;
                }
              }
              for (let i4 = 3 * n3; i4 < e3; i4 += 3) t4[i4 + 0] = l;
              return this._data = t4, this._compactChars = null, this._compactAttrIdx = null, this._compactPalette = null, this._compactFg = 0, void (this._compactBg = 0);
            }
            if (this._data.length >= e3) return;
            const t3 = new Uint32Array(e3);
            t3.set(this._data);
            for (let i3 = this._data.length; i3 < e3; i3 += 3) t3[i3 + 0] = l;
            this._data = t3;
          }
          get(e3) {
            if (null !== this._compactChars) {
              if (e3 >>> 0 >= this._compactChars.length) return [0, "", n2.NULL_CELL_WIDTH, 0];
              const t4 = this._compactChars.charCodeAt(e3);
              return [this._getCompactFg(e3), t4 ? (0, a.stringFromCodePoint)(t4) : "", n2.NULL_CELL_WIDTH, t4];
            }
            const t3 = 3 * e3;
            if (t3 >= this._data.length) return [0, "", n2.NULL_CELL_WIDTH, 0];
            const i3 = this._data[t3 + 0], s3 = 2097151 & i3;
            return [this._data[t3 + 1], 2097152 & i3 ? this._combined.get(e3) : s3 ? (0, a.stringFromCodePoint)(s3) : "", i3 >> 22, 2097152 & i3 ? this._combined.get(e3).charCodeAt(this._combined.get(e3).length - 1) : s3];
          }
          set(e3, t3) {
            this._ensureUnpacked(), this._cacheValid = false, this._data[3 * e3 + 1] = t3[n2.CHAR_DATA_ATTR_INDEX], t3[n2.CHAR_DATA_CHAR_INDEX].length > 1 ? ((this._combined ??= new _(e3)).set(e3, t3[1]), this._data[3 * e3 + 0] = 2097152 | e3 | t3[n2.CHAR_DATA_WIDTH_INDEX] << 22) : this._data[3 * e3 + 0] = t3[n2.CHAR_DATA_CHAR_INDEX].charCodeAt(0) | t3[n2.CHAR_DATA_WIDTH_INDEX] << 22;
          }
          getWidth(e3) {
            if (null !== this._compactChars) return n2.NULL_CELL_WIDTH;
            const t3 = 3 * e3;
            return t3 < this._data.length ? this._data[t3 + 0] >> 22 : n2.NULL_CELL_WIDTH;
          }
          hasWidth(e3) {
            if (null !== this._compactChars) return l;
            const t3 = 3 * e3;
            return t3 < this._data.length ? 12582912 & this._data[t3 + 0] : l;
          }
          getFg(e3) {
            if (null !== this._compactChars) return e3 >>> 0 < this._compactChars.length ? this._getCompactFg(e3) : 0;
            const t3 = 3 * e3;
            return t3 < this._data.length ? this._data[t3 + 1] : 0;
          }
          getBg(e3) {
            if (null !== this._compactChars) return e3 >>> 0 < this._compactChars.length ? this._getCompactBg(e3) : 0;
            const t3 = 3 * e3;
            return t3 < this._data.length ? this._data[t3 + 2] : 0;
          }
          hasContent(e3) {
            if (null !== this._compactChars) return e3 >>> 0 < this._compactChars.length ? this._compactChars.charCodeAt(e3) : 0;
            const t3 = 3 * e3;
            return t3 < this._data.length ? 4194303 & this._data[t3 + 0] : 0;
          }
          getCodePoint(e3) {
            if (null !== this._compactChars) return e3 >>> 0 < this._compactChars.length ? this._compactChars.charCodeAt(e3) : 0;
            const t3 = 3 * e3;
            if (t3 >= this._data.length) return 0;
            const i3 = this._data[t3 + 0];
            return 2097152 & i3 ? this._combined.get(e3).charCodeAt(this._combined.get(e3).length - 1) : 2097151 & i3;
          }
          isCombined(e3) {
            if (null !== this._compactChars) return 0;
            const t3 = 3 * e3;
            return t3 < this._data.length ? 2097152 & this._data[t3 + 0] : 0;
          }
          getString(e3) {
            if (null !== this._compactChars) {
              if (e3 >>> 0 >= this._compactChars.length) return "";
              const t4 = this._compactChars.charCodeAt(e3);
              return t4 ? (0, a.stringFromCodePoint)(t4) : "";
            }
            const t3 = 3 * e3;
            if (t3 >= this._data.length) return "";
            const i3 = this._data[t3 + 0];
            return 2097152 & i3 ? this._combined.get(e3) : 2097151 & i3 ? (0, a.stringFromCodePoint)(2097151 & i3) : "";
          }
          isProtected(e3) {
            if (null !== this._compactChars) return e3 >>> 0 < this._compactChars.length ? 536870912 & this._getCompactBg(e3) : 0;
            const t3 = 3 * e3;
            return t3 < this._data.length ? 536870912 & this._data[t3 + 2] : 0;
          }
          loadCell(e3, t3) {
            if (null !== this._compactChars) {
              if (e3 >>> 0 < this._compactChars.length) if (t3.content = l | this._compactChars.charCodeAt(e3), null !== this._compactAttrIdx) {
                const i3 = 2 * this._compactAttrIdx[e3];
                t3.fg = this._compactPalette[i3], t3.bg = this._compactPalette[i3 + 1];
              } else t3.fg = this._compactFg, t3.bg = this._compactBg;
              else t3.content = l, t3.fg = 0, t3.bg = 0;
              return t3.combinedData = "", f._ext = 0, f._urlId = 0, f.payload = void 0, t3.extended = f, t3;
            }
            return d = 3 * e3, d >= this._data.length ? (t3.content = l, t3.fg = 0, t3.bg = 0, t3.combinedData = "", f._ext = 0, f._urlId = 0, f.payload = void 0, t3.extended = f, t3) : (t3.content = this._data[d + 0], t3.fg = this._data[d + 1], t3.bg = this._data[d + 2], 2097152 & t3.content ? t3.combinedData = this._combined.get(e3) : t3.combinedData = "", t3.extended = this.getExtended(e3), t3);
          }
          getCell(e3, t3) {
            if (!(e3 < 0 || e3 >= this.length)) return t3 ? (this.loadCell(e3, t3), t3) : this.loadCell(e3, new r2.CellData());
          }
          getExtended(e3) {
            return d = 3 * e3, d < this._data.length && 268435456 & this._data[d + 2] ? this._extendedAttrs.get(e3) : (f._ext = 0, f._urlId = 0, f.payload = void 0, f);
          }
          setCell(e3, t3) {
            this._ensureUnpacked(), this._cacheValid = false, 2097152 & t3.content && (this._combined ??= new _(e3)).set(e3, t3.combinedData), 268435456 & t3.bg && (this._extendedAttrs ??= new _(e3)).set(e3, t3.extended), this._data[3 * e3 + 0] = t3.content, this._data[3 * e3 + 1] = t3.fg, this._data[3 * e3 + 2] = t3.bg;
          }
          setCellFromCodepoint(e3, t3, i3, s3) {
            this._ensureUnpacked(), this._cacheValid = false, 268435456 & s3.bg && (this._extendedAttrs ??= new _(e3)).set(e3, s3.extended);
            const r3 = 3 * e3;
            this._data[r3 + 0] = t3 | i3 << 22, this._data[r3 + 1] = s3.fg, this._data[r3 + 2] = s3.bg;
          }
          addCodepointToCell(e3, t3, i3) {
            this._ensureUnpacked(), this._cacheValid = false;
            let s3 = this._data[3 * e3 + 0];
            if (2097152 & s3) {
              const i4 = this._combined;
              i4.set(e3, i4.get(e3) + (0, a.stringFromCodePoint)(t3));
            } else if (2097151 & s3) {
              const i4 = 2097151 & s3;
              (this._combined ??= new _(e3)).set(e3, (0, a.stringFromCodePoint)(i4) + (0, a.stringFromCodePoint)(t3)), s3 &= -2097152, s3 |= 2097152;
            } else s3 = t3 | 1 << 22;
            i3 && (s3 &= -12582913, s3 |= i3 << 22), this._data[3 * e3 + 0] = s3;
          }
          insertCells(e3, t3, i3) {
            if (this._cacheValid = false, (e3 %= this.length) && 2 === this.getWidth(e3 - 1) && this.setCellFromCodepoint(e3 - 1, 0, 1, i3), t3 < this.length - e3) {
              for (let i4 = (0, h.movePlainCells)(this, e3 + t3, e3, this.length - e3 - t3) ? -1 : this.length - e3 - t3 - 1; i4 >= 0; --i4) this.setCell(e3 + t3 + i4, this.loadCell(e3 + i4, u));
              for (let s3 = (0, h.fillCells)(this, e3, e3 + t3, i3) - e3; s3 < t3; ++s3) this.setCell(e3 + s3, i3);
            } else for (let t4 = (0, h.fillCells)(this, e3, this.length, i3); t4 < this.length; ++t4) this.setCell(t4, i3);
            2 === this.getWidth(this.length - 1) && this.setCellFromCodepoint(this.length - 1, 0, 1, i3);
          }
          deleteCells(e3, t3, i3) {
            if (this._cacheValid = false, e3 %= this.length, t3 < this.length - e3) {
              for (let i4 = (0, h.movePlainCells)(this, e3, e3 + t3, this.length - e3 - t3) ? this.length : 0; i4 < this.length - e3 - t3; ++i4) this.setCell(e3 + i4, this.loadCell(e3 + t3 + i4, u));
              for (let e4 = (0, h.fillCells)(this, this.length - t3, this.length, i3); e4 < this.length; ++e4) this.setCell(e4, i3);
            } else for (let t4 = (0, h.fillCells)(this, e3, this.length, i3); t4 < this.length; ++t4) this.setCell(t4, i3);
            e3 && 2 === this.getWidth(e3 - 1) && this.setCellFromCodepoint(e3 - 1, 0, 1, i3), 0 !== this.getWidth(e3) || this.hasContent(e3) || this.setCellFromCodepoint(e3, 0, 1, i3);
          }
          replaceCells(e3, t3, i3, s3 = false) {
            if (this._cacheValid = false, s3) for (e3 && 2 === this.getWidth(e3 - 1) && !this.isProtected(e3 - 1) && this.setCellFromCodepoint(e3 - 1, 0, 1, i3), t3 < this.length && 2 === this.getWidth(t3 - 1) && !this.isProtected(t3) && this.setCellFromCodepoint(t3, 0, 1, i3); e3 < t3 && e3 < this.length; ) this.isProtected(e3) || this.setCell(e3, i3), e3++;
            else for (e3 && 2 === this.getWidth(e3 - 1) && this.setCellFromCodepoint(e3 - 1, 0, 1, i3), t3 < this.length && 2 === this.getWidth(t3 - 1) && this.setCellFromCodepoint(t3, 0, 1, i3), e3 = (0, h.fillCells)(this, e3, Math.min(t3, this.length), i3); e3 < t3 && e3 < this.length; ) this.setCell(e3++, i3);
          }
          resize(e3, t3) {
            if (this._cacheValid = false, e3 === this.length) return null !== this._compactChars ? null !== this._compactAttrIdx && 2 * this._compactAttrIdx.byteLength < this._compactAttrIdx.buffer.byteLength : 4 * this._data.length * 2 < this._data.buffer.byteLength;
            const i3 = 3 * e3;
            if (e3 > this.length) {
              if ((null !== this._compactChars || this._data.length < 3 * this.length) && t3.content === l && 0 === t3.fg && 0 === t3.bg) return this.length = e3, false;
              if (this._ensureUnpacked(), this._data.buffer.byteLength >= 4 * i3) this._data = new Uint32Array(this._data.buffer, 0, i3);
              else {
                const e4 = new Uint32Array(i3);
                e4.set(this._data), this._data = e4;
              }
              for (let i4 = (0, h.fillCells)(this, this.length, e3, t3); i4 < e3; ++i4) this.setCell(i4, t3);
            } else {
              if (null !== this._compactChars) {
                if (e3 < this._compactChars.length) {
                  const t4 = new Array(e3);
                  for (let i4 = 0; i4 < e3; i4++) t4[i4] = this._compactChars.charCodeAt(i4);
                  this._compactChars = g(t4), null !== this._compactAttrIdx && (this._compactAttrIdx = this._compactAttrIdx.subarray(0, e3));
                }
                return this.length = e3, null !== this._compactAttrIdx && 2 * this._compactAttrIdx.byteLength < this._compactAttrIdx.buffer.byteLength;
              }
              i3 < this._data.length && (this._data = this._data.subarray(0, i3)), this._combined && (this._combined = this._combined.trim(e3)), this._extendedAttrs && (this._extendedAttrs = this._extendedAttrs.trim(e3)), e3 && 2 === this.getWidth(e3 - 1) && this.setCellFromCodepoint(e3 - 1, 0, 1, t3);
            }
            return this.length = e3, 4 * i3 * 2 < this._data.buffer.byteLength;
          }
          cleanupMemory() {
            if (null !== this._compactChars) return null !== this._compactAttrIdx && 2 * this._compactAttrIdx.byteLength < this._compactAttrIdx.buffer.byteLength ? (this._compactAttrIdx = new Uint8Array(this._compactAttrIdx), 1) : 0;
            if (4 * this._data.length * 2 < this._data.buffer.byteLength) {
              const e3 = new Uint32Array(this._data.length);
              return e3.set(this._data), this._data = e3, 1;
            }
            return 0;
          }
          fill(e3, t3 = false) {
            if (this._cacheValid = false, t3) for (let t4 = 0; t4 < this.length; ++t4) this.isProtected(t4) || this.setCell(t4, e3);
            else {
              if (this._combined = void 0, this._extendedAttrs = void 0, (null !== this._compactChars || this._data.length < 3 * this.length) && e3.content === l && 0 === e3.fg && 0 === e3.bg) return this._compactChars = null, this._compactAttrIdx = null, this._compactPalette = null, this._compactFg = 0, this._compactBg = 0, void (this._data = c2);
              this._ensureUnpacked();
              for (let t4 = (0, h.fillCells)(this, 0, this.length, e3); t4 < this.length; ++t4) this.setCell(t4, e3);
            }
          }
          resetForScroll(e3, t3) {
            if (t3 && t3 !== this) {
              const i3 = t3._data;
              t3.compact(), t3._data === c2 && i3.length === e3._data.length && i3.byteLength === i3.buffer.byteLength && (this._data = i3);
            }
            this.copyFrom(e3, true);
          }
          copyFrom(e3, t3) {
            if (null !== e3._compactChars) return this._compactChars = e3._compactChars, this._compactAttrIdx = null !== e3._compactAttrIdx ? new Uint8Array(e3._compactAttrIdx) : null, this._compactPalette = null !== e3._compactPalette ? new Uint32Array(e3._compactPalette) : null, this._compactFg = e3._compactFg, this._compactBg = e3._compactBg, this._data = c2, this.length = e3.length, this._combined = void 0, this._extendedAttrs = void 0, this._cache = "", this._cacheValid = false, void (this._isWrapped = e3._isWrapped);
            this._compactChars = null, this._compactAttrIdx = null, this._compactPalette = null, this._compactFg = 0, this._compactBg = 0, this._data.length !== e3._data.length ? this._data = 0 === e3._data.length ? c2 : new Uint32Array(e3._data) : this._data.length > 0 && this._data.set(e3._data), this.length = e3.length, t3 ? (this._combined = void 0, this._extendedAttrs = void 0) : this._copySparseMapsFrom(e3), this._cache = "", this._cacheValid = false, this._isWrapped = e3._isWrapped;
          }
          clone(e3) {
            const t3 = new b(0, void 0, false);
            return null !== this._compactChars ? (t3._compactChars = this._compactChars, t3._compactAttrIdx = null !== this._compactAttrIdx ? new Uint8Array(this._compactAttrIdx) : null, t3._compactPalette = null !== this._compactPalette ? new Uint32Array(this._compactPalette) : null, t3._compactFg = this._compactFg, t3._compactBg = this._compactBg, t3._data = c2, t3.length = this.length, t3._isWrapped = this._isWrapped, t3) : (t3._data = 0 === this._data.length ? c2 : new Uint32Array(this._data), t3.length = this.length, e3 || t3._copySparseMapsFrom(this), t3._isWrapped = this._isWrapped, t3);
          }
          getTrimmedLength() {
            if (null !== this._compactChars) {
              for (let e3 = Math.min(this.length, this._compactChars.length) - 1; e3 >= 0; --e3) if (this._compactChars.charCodeAt(e3)) return e3 + 1;
              return 0;
            }
            for (let e3 = Math.min(this.length, this._data.length / 3 | 0) - 1; e3 >= 0; --e3) if (4194303 & this._data[3 * e3 + 0]) return e3 + (this._data[3 * e3 + 0] >> 22);
            return 0;
          }
          getUndimmedText(e3) {
            let t3 = "", i3 = -1;
            const s3 = Math.min(e3, this.length);
            for (let e4 = 0; e4 < s3; e4++) {
              if (0 === this.getWidth(e4)) continue;
              const s4 = this.getString(e4) || " ";
              -1 === i3 && " " !== s4 && s4.trim() && (i3 = e4), 134217728 & this.getBg(e4) || (t3 += s4);
            }
            return { text: t3, firstVisibleColumn: i3 };
          }
          getSameStyleText(e3, t3) {
            if (e3 + 1 >= t3) return;
            const i3 = this._compactChars;
            if (null !== i3) {
              if (!i3.charCodeAt(e3)) return;
              const s4 = this._compactAttrIdx;
              let r4 = e3 + 1;
              for (; r4 < t3 && (!s4 || s4[r4] === s4[e3]) && i3.charCodeAt(r4); ) r4++;
              return r4 > e3 + 1 ? i3.slice(e3, r4) : void 0;
            }
            const s3 = this._data, r3 = 3 * e3, n3 = s3[r3 + 1], a2 = s3[r3 + 2];
            if (268435456 & a2) return;
            let o2 = "";
            for (let e4 = r3; e4 < 3 * t3; e4 += 3) {
              const t4 = s3[e4];
              if ((-65536 & t4) !== l || !(65535 & t4) || s3[e4 + 1] !== n3 || s3[e4 + 2] !== a2) break;
              o2 += String.fromCharCode(65535 & t4);
            }
            return o2.length > 1 ? o2 : void 0;
          }
          mayHaveExtendedAttrs() {
            return void 0 !== this._extendedAttrs;
          }
          getStoredLength() {
            return null !== this._compactChars ? this._compactChars.length : this._data.length / 3;
          }
          getNoBgTrimmedLength() {
            if (null !== this._compactChars) {
              const e3 = Math.min(this.length, this._compactChars.length);
              if (null === this._compactAttrIdx) {
                if (50331648 & this._compactBg) return e3;
                for (let t4 = e3 - 1; t4 >= 0; --t4) if (this._compactChars.charCodeAt(t4)) return t4 + 1;
                return 0;
              }
              const t3 = this._compactAttrIdx, i3 = this._compactPalette;
              for (let s3 = e3 - 1; s3 >= 0; --s3) if (this._compactChars.charCodeAt(s3) || 50331648 & i3[2 * t3[s3] + 1]) return s3 + 1;
              return 0;
            }
            for (let e3 = Math.min(this.length, this._data.length / 3 | 0) - 1; e3 >= 0; --e3) if (4194303 & this._data[3 * e3 + 0] || 50331648 & this._data[3 * e3 + 2]) return e3 + (this._data[3 * e3 + 0] >> 22);
            return 0;
          }
          copyCellsFrom(e3, t3, i3, s3, r3) {
            if (e3 === this && i3 === t3) return;
            if (this._ensureUnpacked(), this._cacheValid = false, null !== e3._compactChars) {
              const n4 = e3._compactChars, a3 = n4.length, o2 = e3._compactAttrIdx, h2 = e3._compactPalette, c3 = e3._compactFg, _2 = e3._compactBg;
              if (r3) for (let e4 = s3 - 1; e4 >= 0; e4--) {
                const s4 = t3 + e4, r4 = 3 * (i3 + e4);
                if (s4 >>> 0 < a3) if (this._data[r4 + 0] = l | n4.charCodeAt(s4), null !== o2 && null !== h2) {
                  const e5 = 2 * o2[s4];
                  this._data[r4 + 1] = h2[e5], this._data[r4 + 2] = h2[e5 + 1];
                } else this._data[r4 + 1] = c3, this._data[r4 + 2] = _2;
                else this._data[r4 + 0] = l, this._data[r4 + 1] = 0, this._data[r4 + 2] = 0;
              }
              else for (let e4 = 0; e4 < s3; e4++) {
                const s4 = t3 + e4, r4 = 3 * (i3 + e4);
                if (s4 >>> 0 < a3) if (this._data[r4 + 0] = l | n4.charCodeAt(s4), null !== o2 && null !== h2) {
                  const e5 = 2 * o2[s4];
                  this._data[r4 + 1] = h2[e5], this._data[r4 + 2] = h2[e5 + 1];
                } else this._data[r4 + 1] = c3, this._data[r4 + 2] = _2;
                else this._data[r4 + 0] = l, this._data[r4 + 1] = 0, this._data[r4 + 2] = 0;
              }
              return;
            }
            const n3 = e3._data, a2 = n3.length;
            if (r3) for (let r4 = s3 - 1; r4 >= 0; r4--) {
              const s4 = 3 * (t3 + r4), o2 = 3 * (i3 + r4);
              s4 < a2 ? (this._data[o2 + 0] = n3[s4 + 0], this._data[o2 + 1] = n3[s4 + 1], this._data[o2 + 2] = n3[s4 + 2], this._copyCellMapsFrom(e3, t3 + r4, i3 + r4)) : (this._data[o2 + 0] = l, this._data[o2 + 1] = 0, this._data[o2 + 2] = 0);
            }
            else for (let r4 = 0; r4 < s3; r4++) {
              const s4 = 3 * (t3 + r4), o2 = 3 * (i3 + r4);
              s4 < a2 ? (this._data[o2 + 0] = n3[s4 + 0], this._data[o2 + 1] = n3[s4 + 1], this._data[o2 + 2] = n3[s4 + 2], this._copyCellMapsFrom(e3, t3 + r4, i3 + r4)) : (this._data[o2 + 0] = l, this._data[o2 + 1] = 0, this._data[o2 + 2] = 0);
            }
          }
          translateToString(e3, t3, i3, s3) {
            const r3 = (void 0 === t3 || 0 === t3) && void 0 === i3 && void 0 === s3;
            if (r3 && this._cacheValid && e3 === this._cacheTrimmed) return this._cache;
            if (t3 = t3 ?? 0, i3 = i3 ?? this.length, e3 && (i3 = Math.min(i3, this.getTrimmedLength())), s3 && (s3.length = 0), null !== this._compactChars && !s3 && 0 === t3 && i3 === this._compactChars.length && !this._compactChars.includes("\0")) return this._compactChars;
            const o2 = [];
            if (null !== this._compactChars) {
              const e4 = this._compactChars, r4 = e4.length;
              for (; t3 < i3; ) {
                const i4 = t3 >>> 0 < r4 ? e4.charCodeAt(t3) : 0, a2 = i4 ? String.fromCharCode(i4) : n2.WHITESPACE_CELL_CHAR;
                o2.push(a2), s3 && s3.push(t3), t3 += 1;
              }
            } else {
              const e4 = this._data.length;
              for (; t3 < i3; ) {
                const i4 = 3 * t3, r4 = i4 < e4 ? this._data[i4 + 0] : l, h3 = 2097151 & r4, c3 = 2097152 & r4 ? this._combined.get(t3) : h3 ? (0, a.stringFromCodePoint)(h3) : n2.WHITESPACE_CELL_CHAR;
                if (o2.push(c3), s3) for (let e5 = 0; e5 < c3.length; ++e5) s3.push(t3);
                t3 += r4 >> 22 || 1;
              }
            }
            s3 && s3.push(t3);
            const h2 = o2.join("");
            return r3 && (this._cache = h2, this._cacheValid = true, this._cacheTrimmed = !!e3), h2;
          }
          _copyCellMapsFrom(e3, t3, i3) {
            const s3 = 3 * t3;
            s3 >= e3._data.length || (2097152 & e3._data[s3 + 0] && (this._combined ??= new _(i3)).set(i3, e3._combined.get(t3)), 268435456 & e3._data[s3 + 2] && (this._extendedAttrs ??= new _(i3)).set(i3, e3._extendedAttrs.get(t3)));
          }
          _copySparseMapsFrom(e3) {
            if (this._combined = void 0, this._extendedAttrs = void 0, void 0 === e3._combined && void 0 === e3._extendedAttrs) return;
            const t3 = Math.min(e3.length, e3._data.length / 3 | 0);
            for (let i3 = 0; i3 < t3; i3++) this._copyCellMapsFrom(e3, i3, i3);
          }
        }
        t2.BufferLine = b;
      }, 732(e2, t2) {
        function i2(e3, t3, i3) {
          if (t3 === e3.length - 1) return e3[t3].getTrimmedLength();
          const s2 = !e3[t3].hasContent(i3 - 1) && 1 === e3[t3].getWidth(i3 - 1), r2 = 2 === e3[t3 + 1].getWidth(0);
          return s2 && r2 ? i3 - 1 : i3;
        }
        Object.defineProperty(t2, "__esModule", { value: true }), t2.reflowLargerGetLinesToRemove = function(e3, t3, s2, r2, n2, a) {
          const o = [];
          for (let h = 0; h < e3.length - 1; h++) {
            let c2 = h, l = e3.get(++c2);
            if (!l.isWrapped) continue;
            const _ = [e3.get(h)];
            for (; c2 < e3.length && l.isWrapped; ) _.push(l), l = e3.get(++c2);
            if (!a && r2 >= h && r2 < c2) {
              h += _.length - 1;
              continue;
            }
            let d = 0, u = i2(_, d, t3), f = 1, p = 0;
            for (; f < _.length; ) {
              const e4 = i2(_, f, t3), r3 = e4 - p, a2 = s2 - u, o2 = Math.min(r3, a2);
              _[d].copyCellsFrom(_[f], p, u, o2, false), u += o2, u === s2 && (d++, u = 0), p += o2, p === e4 && (f++, p = 0), 0 === u && 0 !== d && 2 === _[d - 1].getWidth(s2 - 1) && (_[d].copyCellsFrom(_[d - 1], s2 - 1, u++, 1, false), _[d - 1].setCell(s2 - 1, n2));
            }
            _[d].replaceCells(u, s2, n2);
            let g = 0;
            for (let e4 = _.length - 1; e4 > 0 && (e4 > d || 0 === _[e4].getTrimmedLength()); e4--) g++;
            g > 0 && (o.push(h + _.length - g), o.push(g)), h += _.length - 1;
          }
          return o;
        }, t2.reflowLargerCreateNewLayout = function(e3, t3) {
          const i3 = [];
          let s2 = 0, r2 = t3[s2], n2 = 0;
          for (let a = 0; a < e3.length; a++) if (r2 === a) {
            const i4 = t3[++s2];
            e3.onDeleteEmitter.fire({ index: a - n2, amount: i4, reflow: true }), a += i4 - 1, n2 += i4, r2 = t3[++s2];
          } else i3.push(a);
          return { layout: i3, countRemoved: n2 };
        }, t2.reflowLargerApplyNewLayout = function(e3, t3) {
          const i3 = [];
          for (let s2 = 0; s2 < t3.length; s2++) i3.push(e3.get(t3[s2]));
          for (let t4 = 0; t4 < i3.length; t4++) e3.set(t4, i3[t4]);
          e3.length = t3.length;
        }, t2.reflowSmallerGetNewLineLengths = function(e3, t3, s2) {
          const r2 = [];
          let n2 = 0;
          for (let s3 = 0; s3 < e3.length; s3++) n2 += i2(e3, s3, t3);
          let a = 0, o = 0, h = 0;
          for (; h < n2; ) {
            if (n2 - h < s2) {
              r2.push(n2 - h);
              break;
            }
            a += s2;
            const c2 = i2(e3, o, t3);
            a > c2 && (a -= c2, o++);
            const l = 2 === e3[o].getWidth(a - 1);
            l && a--;
            const _ = l ? s2 - 1 : s2;
            r2.push(_), h += _;
          }
          return r2;
        }, t2.getWrappedLineTrimmedLength = i2;
      }, 4097(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.BufferSet = void 0;
        const s2 = i2(4812), r2 = i2(1073), n2 = i2(8636);
        class a extends s2.Disposable {
          constructor(e3, t3, i3) {
            super(), this._optionsService = e3, this._bufferService = t3, this._logService = i3, this._normalBuffer = this._register(new s2.MutableDisposable()), this._altBuffer = this._register(new s2.MutableDisposable()), this._onBufferActivate = this._register(new n2.Emitter()), this.onBufferActivate = this._onBufferActivate.event, this.reset(), this._register(this._optionsService.onSpecificOptionChange("scrollback", () => this.resize(this._bufferService.cols, this._bufferService.rows))), this._register(this._optionsService.onSpecificOptionChange("tabStopWidth", () => this.setupTabStops()));
          }
          reset() {
            this._normal = new r2.Buffer(true, this._optionsService, this._bufferService, this._logService), this._normalBuffer.value = this._normal, this._normal.fillViewportRows(), this._alt = new r2.Buffer(false, this._optionsService, this._bufferService, this._logService), this._altBuffer.value = this._alt, this._activeBuffer = this._normal, this._onBufferActivate.fire({ activeBuffer: this._normal, inactiveBuffer: this._alt }), this.setupTabStops();
          }
          get alt() {
            return this._alt;
          }
          get active() {
            return this._activeBuffer;
          }
          get normal() {
            return this._normal;
          }
          activateNormalBuffer() {
            this._activeBuffer !== this._normal && (this._normal.x = this._alt.x, this._normal.y = this._alt.y, this._alt.clearAllMarkers(), this._alt.clear(), this._activeBuffer = this._normal, this._onBufferActivate.fire({ activeBuffer: this._normal, inactiveBuffer: this._alt }));
          }
          activateAltBuffer(e3) {
            this._activeBuffer !== this._alt && (this._alt.fillViewportRows(e3), this._alt.x = this._normal.x, this._alt.y = this._normal.y, this._activeBuffer = this._alt, this._onBufferActivate.fire({ activeBuffer: this._alt, inactiveBuffer: this._normal }));
          }
          resize(e3, t3) {
            this._normal.resize(e3, t3), this._alt.resize(e3, t3), this.setupTabStops(e3);
          }
          setupTabStops(e3) {
            this._normal.setupTabStops(e3), this._alt.setupTabStops(e3);
          }
        }
        t2.BufferSet = a;
      }, 3055(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.CellData = void 0;
        const s2 = i2(726), r2 = i2(8938), n2 = i2(5451);
        class a extends n2.AttributeData {
          constructor() {
            super(...arguments), this.content = 0, this.fg = 0, this.bg = 0, this.extended = new n2.ExtendedAttrs(), this.combinedData = "";
          }
          static fromCharData(e3) {
            const t3 = new a();
            return t3.setFromCharData(e3), t3;
          }
          isCombined() {
            return 2097152 & this.content;
          }
          getWidth() {
            return this.content >> 22;
          }
          getChars() {
            return 2097152 & this.content ? this.combinedData : 2097151 & this.content ? (0, s2.stringFromCodePoint)(2097151 & this.content) : "";
          }
          getCode() {
            return this.isCombined() ? this.combinedData.charCodeAt(this.combinedData.length - 1) : 2097151 & this.content;
          }
          setFromCharData(e3) {
            this.fg = e3[r2.CHAR_DATA_ATTR_INDEX], this.bg = 0;
            let t3 = false;
            if (e3[r2.CHAR_DATA_CHAR_INDEX].length > 2) t3 = true;
            else if (2 === e3[r2.CHAR_DATA_CHAR_INDEX].length) {
              const i3 = e3[r2.CHAR_DATA_CHAR_INDEX].charCodeAt(0);
              if (55296 <= i3 && i3 <= 56319) {
                const s3 = e3[r2.CHAR_DATA_CHAR_INDEX].charCodeAt(1);
                56320 <= s3 && s3 <= 57343 ? this.content = 1024 * (i3 - 55296) + s3 - 56320 + 65536 | e3[r2.CHAR_DATA_WIDTH_INDEX] << 22 : t3 = true;
              } else t3 = true;
            } else this.content = e3[r2.CHAR_DATA_CHAR_INDEX].charCodeAt(0) | e3[r2.CHAR_DATA_WIDTH_INDEX] << 22;
            t3 && (this.combinedData = e3[r2.CHAR_DATA_CHAR_INDEX], this.content = 2097152 | e3[r2.CHAR_DATA_WIDTH_INDEX] << 22);
          }
          getAsCharData() {
            return [this.fg, this.getChars(), this.getWidth(), this.getCode()];
          }
          attributesEquals(e3) {
            if (this.getFgColorMode() !== e3.getFgColorMode() || this.getFgColor() !== e3.getFgColor()) return false;
            if (this.getBgColorMode() !== e3.getBgColorMode() || this.getBgColor() !== e3.getBgColor()) return false;
            if (this.isInverse() !== e3.isInverse()) return false;
            if (this.isBold() !== e3.isBold()) return false;
            if (this.isUnderline() !== e3.isUnderline()) return false;
            if (this.isUnderline()) {
              if (this.getUnderlineStyle() !== e3.getUnderlineStyle()) return false;
              const t3 = this.isUnderlineColorDefault(), i3 = e3.isUnderlineColorDefault();
              if (!t3 || !i3) {
                if (t3 !== i3) return false;
                if (this.getUnderlineColor() !== e3.getUnderlineColor()) return false;
                if (this.getUnderlineColorMode() !== e3.getUnderlineColorMode()) return false;
              }
            }
            return this.isOverline() === e3.isOverline() && this.isBlink() === e3.isBlink() && this.isInvisible() === e3.isInvisible() && this.isItalic() === e3.isItalic() && this.isDim() === e3.isDim() && this.isStrikethrough() === e3.isStrikethrough();
          }
        }
        t2.CellData = a;
      }, 8938(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.WHITESPACE_CELL_CODE = t2.WHITESPACE_CELL_WIDTH = t2.WHITESPACE_CELL_CHAR = t2.NULL_CELL_CODE = t2.NULL_CELL_WIDTH = t2.NULL_CELL_CHAR = t2.CHAR_DATA_CODE_INDEX = t2.CHAR_DATA_WIDTH_INDEX = t2.CHAR_DATA_CHAR_INDEX = t2.CHAR_DATA_ATTR_INDEX = t2.DEFAULT_EXT = t2.DEFAULT_ATTR = t2.DEFAULT_COLOR = void 0, t2.DEFAULT_COLOR = 0, t2.DEFAULT_ATTR = t2.DEFAULT_COLOR << 9 | 256, t2.DEFAULT_EXT = 0, t2.CHAR_DATA_ATTR_INDEX = 0, t2.CHAR_DATA_CHAR_INDEX = 1, t2.CHAR_DATA_WIDTH_INDEX = 2, t2.CHAR_DATA_CODE_INDEX = 3, t2.NULL_CELL_CHAR = "", t2.NULL_CELL_WIDTH = 1, t2.NULL_CELL_CODE = 0, t2.WHITESPACE_CELL_CHAR = " ", t2.WHITESPACE_CELL_WIDTH = 1, t2.WHITESPACE_CELL_CODE = 32;
      }, 8158(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.Marker = void 0;
        const s2 = i2(4812), r2 = i2(8636);
        class n2 {
          get id() {
            return this._id;
          }
          constructor(e3) {
            this.line = e3, this.isDisposed = false, this._disposables = [], this._id = n2._nextId++, this._onDispose = this.register(new r2.Emitter()), this.onDispose = this._onDispose.event;
          }
          dispose() {
            this.isDisposed || (this.isDisposed = true, this.line = -1, this._onDispose.fire(), (0, s2.dispose)(this._disposables), this._disposables.length = 0);
          }
          register(e3) {
            return this._disposables.push(e3), e3;
          }
        }
        t2.Marker = n2, n2._nextId = 1;
      }, 6760(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.DEFAULT_CHARSET = t2.CHARSETS = void 0, t2.CHARSETS = {}, t2.DEFAULT_CHARSET = t2.CHARSETS.B, t2.CHARSETS[0] = { "`": "\u25C6", a: "\u2592", b: "\u2409", c: "\u240C", d: "\u240D", e: "\u240A", f: "\xB0", g: "\xB1", h: "\u2424", i: "\u240B", j: "\u2518", k: "\u2510", l: "\u250C", m: "\u2514", n: "\u253C", o: "\u23BA", p: "\u23BB", q: "\u2500", r: "\u23BC", s: "\u23BD", t: "\u251C", u: "\u2524", v: "\u2534", w: "\u252C", x: "\u2502", y: "\u2264", z: "\u2265", "{": "\u03C0", "|": "\u2260", "}": "\xA3", "~": "\xB7" }, t2.CHARSETS.A = { "#": "\xA3" }, t2.CHARSETS.B = void 0, t2.CHARSETS[4] = { "#": "\xA3", "@": "\xBE", "[": "ij", "\\": "\xBD", "]": "|", "{": "\xA8", "|": "f", "}": "\xBC", "~": "\xB4" }, t2.CHARSETS.C = t2.CHARSETS[5] = { "[": "\xC4", "\\": "\xD6", "]": "\xC5", "^": "\xDC", "`": "\xE9", "{": "\xE4", "|": "\xF6", "}": "\xE5", "~": "\xFC" }, t2.CHARSETS.R = { "#": "\xA3", "@": "\xE0", "[": "\xB0", "\\": "\xE7", "]": "\xA7", "{": "\xE9", "|": "\xF9", "}": "\xE8", "~": "\xA8" }, t2.CHARSETS.Q = { "@": "\xE0", "[": "\xE2", "\\": "\xE7", "]": "\xEA", "^": "\xEE", "`": "\xF4", "{": "\xE9", "|": "\xF9", "}": "\xE8", "~": "\xFB" }, t2.CHARSETS.K = { "@": "\xA7", "[": "\xC4", "\\": "\xD6", "]": "\xDC", "{": "\xE4", "|": "\xF6", "}": "\xFC", "~": "\xDF" }, t2.CHARSETS.Y = { "#": "\xA3", "@": "\xA7", "[": "\xB0", "\\": "\xE7", "]": "\xE9", "`": "\xF9", "{": "\xE0", "|": "\xF2", "}": "\xE8", "~": "\xEC" }, t2.CHARSETS.E = t2.CHARSETS[6] = { "@": "\xC4", "[": "\xC6", "\\": "\xD8", "]": "\xC5", "^": "\xDC", "`": "\xE4", "{": "\xE6", "|": "\xF8", "}": "\xE5", "~": "\xFC" }, t2.CHARSETS.Z = { "#": "\xA3", "@": "\xA7", "[": "\xA1", "\\": "\xD1", "]": "\xBF", "{": "\xB0", "|": "\xF1", "}": "\xE7" }, t2.CHARSETS.H = t2.CHARSETS[7] = { "@": "\xC9", "[": "\xC4", "\\": "\xD6", "]": "\xC5", "^": "\xDC", "`": "\xE9", "{": "\xE4", "|": "\xF6", "}": "\xE5", "~": "\xFC" }, t2.CHARSETS["="] = { "#": "\xF9", "@": "\xE0", "[": "\xE9", "\\": "\xE7", "]": "\xEA", "^": "\xEE", _: "\xE8", "`": "\xF4", "{": "\xE4", "|": "\xF6", "}": "\xFC", "~": "\xFB" };
      }, 7566(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.isFastPathOn = void 0, t2.setFastPath = function(e3) {
          t2.isFastPathOn = e3;
        }, t2.isFastPathOn = false;
      }, 1347(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.GroundRun = void 0, t2.attachGroundRun = function(e3, t3, i3, s3, n3, a2) {
          const o2 = e3._parser;
          if (!(o2 instanceof r2.EscapeSequenceParser)) return;
          let h2 = null;
          o2.groundRun = (r3, c3, l2) => (h2 ??= new b(e3, o2, e3._dirtyRowTracker, t3, i3, s3, n3, a2), h2.run(e3._curAttrData, r3, c3, l2));
        };
        const s2 = i2(6107), r2 = i2(6717), n2 = i2(6760), a = i2(118);
        function o(e3) {
          return e3 >= 32 && e3 <= 126 || e3 >= 160;
        }
        const h = new Uint32Array(0), c2 = new Uint8Array(0);
        function l(e3, t3, i3, s3, r3, n3, a2, o2, h2) {
          const c3 = Math.min(n3, r3 + i3 - t3);
          let l2 = 3 * t3, _2 = r3;
          for (; _2 < c3; _2++) {
            const t4 = s3[_2];
            if (t4 < 160 || t4 > 65535 || 173 === t4 || 1 !== a2[t4]) break;
            e3[l2] = 4194304 | t4, e3[l2 + 1] = o2, e3[l2 + 2] = h2, l2 += 3;
          }
          return _2 > r3 ? _2 - r3 : 0;
        }
        function _(e3, t3, i3, s3) {
          e3[3 * t3] = 4194304, e3[3 * t3 + 1] = i3, e3[3 * t3 + 2] = s3;
        }
        const d = new Int32Array(32), u = [109, 72, 75, 65, 66, 67, 68, 71, 88];
        function f(e3) {
          for (const t3 of u) if (1 !== e3._csiHandlers[t3]?.length) return false;
          return 1 === e3._escHandlers[10288]?.length && 1 === e3._escHandlers[10306]?.length;
        }
        const p = /* @__PURE__ */ new Map();
        function g(e3) {
          if (!e3) return null;
          let t3 = p.get(e3);
          if (!t3) {
            t3 = new Uint16Array(127);
            for (let i3 = 0; i3 < 127; i3++) t3[i3] = (e3[String.fromCharCode(i3)] || String.fromCharCode(i3)).charCodeAt(0);
            p.set(e3, t3);
          }
          return t3;
        }
        const v = /* @__PURE__ */ new Map();
        function m(e3) {
          let t3 = v.get(e3);
          return t3 || (t3 = new Uint8Array(65536).fill(255), v.set(e3, t3)), t3;
        }
        class b {
          constructor(e3, t3, i3, s3, r3, n3, a2, o2) {
            this._handler = e3, this._parser = t3, this._dirtyRows = i3, this._bufferService = s3, this._charsetService = r3, this._coreService = n3, this._optionsService = a2, this._unicodeService = o2, this._widths = c2, this._widthsVersion = "", this._csi = 0, this._csiFinal = 0, this._csiCount = 0, this._sgrFg = 0, this._sgrBg = 0, this._cupX = 0, this._cupY = 0;
          }
          run(e3, t3, i3, r3) {
            let d2 = 0 | e3.fg, u2 = 0 | e3.bg;
            if (this._coreService.modes.insertMode || 268435456 & u2 || 0 !== e3.extended.urlId || this._optionsService.rawOptions.screenReaderMode) return i3;
            const p2 = this._unicodeService, v2 = p2.activeVersion;
            if (v2 !== this._widthsVersion) {
              if ("6" !== v2 && "11" !== v2 && "orca-11-zwj" !== v2) return i3;
              this._widths = c2, this._widthsVersion = v2;
            }
            let b2 = this._widths;
            if (this._parser.precedingJoinState >> 3) return i3;
            const S = this._bufferService.buffer;
            let y = this._bufferService.cols;
            const C = 0 === e3.extended.ext, w = this._coreService.decPrivateModes.wraparound;
            let A = S.x, B = g(this._charsetService.charset);
            const k = this._parser;
            let x = null, E = h, D = i3, T = D, L = 0;
            for (; D < r3; ) {
              let i4 = t3[D];
              if (null !== B && i4 >= 32 && i4 < 127 && (i4 = B[i4]), null === x && i4 >= 32) {
                const e4 = S.lines.get(S.ybase + S.y);
                if (!e4 || !o(i4) || A > 0 && 2 === e4.getWidth(A - 1)) break;
                e4._ensureUnpacked(), E = e4._data, x = e4;
              }
              if (null === B && i4 >= 32 && i4 < 127) {
                const i5 = y - A;
                if (i5 <= 0) {
                  if (!w) break;
                  if (e3.fg = d2, e3.bg = u2, x = this._wrapGroundRun(x, A, d2, u2), null === x) return this._parser.precedingJoinState = 0, D;
                  E = x._data, y = this._bufferService.cols, A = 0;
                  continue;
                }
                const n3 = (0, s2.writeAsciiCells)(E, 3 * A, t3, D, i5 < r3 - D ? D + i5 : r3, d2, u2);
                A += n3, D += n3;
                continue;
              }
              i4 >= 32 && b2 === c2 && (b2 = this._widths = m(v2));
              const h2 = i4 < 160 ? 0 : l(E, A, y, t3, D, r3, b2, d2, u2);
              if (h2 > 0) {
                A += h2, D += h2;
                continue;
              }
              if (i4 >= 160 && 173 !== i4 || i4 >= 32 && i4 < 127) {
                let t4 = i4 < 65536 ? b2[i4] : p2.wcwidth(i4);
                if (255 === t4 && (t4 = p2.wcwidth(i4), b2[i4] = t4), 0 === t4 || i4 === a.KITTY_PLACEHOLDER && !C) break;
                if (A + t4 > y) {
                  if (!w) break;
                  if (e3.fg = d2, e3.bg = u2, x = this._wrapGroundRun(x, A, d2, u2), null === x) return this._parser.precedingJoinState = 0, D;
                  E = x._data, y = this._bufferService.cols, A = 0;
                }
                const s3 = 3 * A;
                E[s3] = i4 | t4 << 22, E[s3 + 1] = d2, E[s3 + 2] = u2, 2 === t4 && (E[s3 + 3] = 0, E[s3 + 4] = d2, E[s3 + 5] = u2), A += t4, D++;
                continue;
              }
              if (10 === i4 || 13 === i4 || 9 === i4 && A < y) {
                if (D > T && (x._cacheValid = false, A < y && 0 === E[3 * A] && _(E, A, d2, u2)), 13 === i4 && D + 1 < r3 && 10 === t3[D + 1] && (i4 = 10, A = 0, D++), S.x = A, 10 === i4) {
                  if (e3.fg = d2, e3.bg = u2, this._handler.lineFeed(), this._bufferService.buffers.active !== S) return this._parser.precedingJoinState = 0, D + 1;
                  y = this._bufferService.cols;
                } else this._dirtyRows.markDirty(S.y), S.x = 13 === i4 ? 0 : S.nextStop(A);
                A = S.x, x = null, D++, T = D;
                continue;
              }
              if (27 !== i4 || !(k.hasOnlyBuiltins ||= f(k))) break;
              if (40 === t3[D + 1] && D + 2 < r3 && (48 === t3[D + 2] || 66 === t3[D + 2])) {
                D > T && (x._cacheValid = false, A < y && 0 === E[3 * A] && _(E, A, d2, u2)), this._charsetService.setgCharset(0, 48 === t3[D + 2] ? n2.CHARSETS[0] : n2.DEFAULT_CHARSET), B = g(this._charsetService.charset), D += 3, T = D;
                continue;
              }
              const L2 = this._readPlainCsi(t3, D, r3, d2, u2, C);
              if (0 === L2 || !S.lines.get(S.ybase + S.y)) break;
              D > T && (x._cacheValid = false, A < y && 0 === E[3 * A] && _(E, A, d2, u2)), D = L2, T = D, 1 === this._csi ? (this._dirtyRows.markDirty(S.y), A = Math.min(y - 1, this._cupX), S.x = A, S.y = Math.min(this._bufferService.rows - 1, this._cupY), this._dirtyRows.markDirty(S.y), x = null) : 2 === this._csi ? (this._dirtyRows.markDirty(S.y), A = this._movePlainCursor(A, y), S.x = A, this._dirtyRows.markDirty(S.y), x = null) : 3 === this._csi ? (this._dirtyRows.markDirty(S.y), e3.fg = d2, e3.bg = u2, A = this._erasePlainCells(A, y), S.x = A, x = null) : (d2 = this._sgrFg, u2 = this._sgrBg);
            }
            if (D > T) {
              x._cacheValid = false;
              const e4 = null !== B && t3[D - 1] < 127 ? B[t3[D - 1]] : t3[D - 1];
              L = p2.charProperties(e4, 0), A < y && 0 === E[3 * A] && !(D < r3 && o(t3[D])) && (E[3 * A] = 4194304, E[3 * A + 1] = d2, E[3 * A + 2] = u2);
            }
            return D > i3 && (this._parser.precedingJoinState = L, e3.fg = d2, e3.bg = u2, null !== x && (S.x = A, this._dirtyRows.markDirty(S.y))), D;
          }
          _wrapGroundRun(e3, t3, i3, s3) {
            const r3 = this._bufferService.buffer, n3 = this._bufferService.cols;
            for (let r4 = t3; r4 < n3; r4++) e3._data[3 * r4] = 4194304, e3._data[3 * r4 + 1] = i3, e3._data[3 * r4 + 2] = s3;
            if (e3._cacheValid = false, this._dirtyRows.markDirty(r3.y), r3.x = 0, r3.y++, r3.y === r3.scrollBottom + 1) {
              if (r3.y--, this._bufferService.scroll(this._handler._eraseAttrData(), true), this._bufferService.buffers.active !== r3) return null;
            } else r3.y >= this._bufferService.rows && (r3.y = this._bufferService.rows - 1), r3.setWrapped(r3.ybase + r3.y, true);
            const a2 = r3.lines.get(r3.ybase + r3.y);
            return a2 ? (a2._ensureUnpacked(), a2) : null;
          }
          _movePlainCursor(e3, t3) {
            const i3 = this._bufferService.buffer, s3 = this._csiCount, r3 = e3 < t3 ? e3 : t3 - 1;
            switch (this._csiFinal) {
              case 65: {
                const e4 = i3.y - i3.scrollTop;
                return i3.y = Math.max(0, i3.y - (e4 >= 0 && e4 < s3 ? e4 : s3)), r3;
              }
              case 66: {
                const e4 = i3.scrollBottom - i3.y;
                return i3.y = Math.min(this._bufferService.rows - 1, i3.y + (e4 >= 0 && e4 < s3 ? e4 : s3)), r3;
              }
              case 67:
                return Math.min(t3 - 1, r3 + s3);
              case 68:
                return Math.max(0, r3 - s3);
              default:
                return Math.min(t3 - 1, s3 - 1);
            }
          }
          _erasePlainCells(e3, t3) {
            const i3 = this._bufferService.buffer, s3 = i3.lines.get(i3.ybase + i3.y), r3 = i3.getNullCell(this._handler._eraseAttrData());
            if (88 === this._csiFinal) {
              const i4 = e3 < t3 ? e3 : t3 - 1;
              return s3.replaceCells(i4, i4 + this._csiCount, r3), i4;
            }
            if (1 === this._csiCount) return s3.replaceCells(0, e3 + 1, r3), e3;
            const n3 = 2 === this._csiCount ? 0 : e3;
            return s3.replaceCells(n3, t3, r3), 0 === n3 && i3.setWrapped(i3.ybase + i3.y, false), e3;
          }
          _readPlainCsi(e3, t3, i3, s3, r3, n3) {
            if (t3 + 2 >= i3 || 91 !== e3[t3 + 1]) return 0;
            const a2 = d;
            let o2 = 0, h2 = 0, c3 = t3 + 2;
            for (; ; c3++) {
              if (c3 >= i3) return 0;
              const t4 = e3[c3];
              if (t4 >= 48 && t4 <= 57) {
                if (h2 = 10 * h2 + t4 - 48, h2 > 65535) return 0;
              } else {
                if (!(59 === t4 || 109 === t4 || t4 >= 65 && t4 <= 68 || 71 === t4 || 72 === t4 || 75 === t4 || 88 === t4)) return 0;
                if (32 === o2) return 0;
                if (a2[o2++] = h2, h2 = 0, 109 === t4) break;
                if (72 === t4) return this._coreService.decPrivateModes.origin ? 0 : (this._cupX = o2 >= 2 ? (a2[1] || 1) - 1 : 0, this._cupY = (a2[0] || 1) - 1, this._csi = 1, c3 + 1);
                if (59 !== t4) return this._csiFinal = t4, 75 === t4 ? a2[0] > 2 ? 0 : (this._csiCount = a2[0], this._csi = 3, c3 + 1) : this._coreService.decPrivateModes.origin ? 0 : (this._csiCount = a2[0] || 1, this._csi = 88 === t4 ? 3 : 2, c3 + 1);
              }
            }
            const l2 = 67108863;
            for (let e4 = 0; e4 < o2; e4++) {
              const t4 = a2[e4];
              if (0 === t4) {
                if (!n3) return 0;
                s3 = 0, r3 = 0;
              } else if (t4 >= 30 && t4 <= 37) s3 = s3 & ~l2 | 16777216 | t4 - 30;
              else if (t4 >= 40 && t4 <= 47) r3 = r3 & ~l2 | 16777216 | t4 - 40;
              else if (t4 >= 90 && t4 <= 97) s3 = s3 & ~l2 | 16777224 | t4 - 90;
              else if (t4 >= 100 && t4 <= 107) r3 = r3 & ~l2 | 16777224 | t4 - 100;
              else if (38 === t4 || 48 === t4) {
                let i4 = 0;
                if (e4 + 2 < o2 && 5 === a2[e4 + 1]) i4 = 33554432 | 255 & a2[e4 + 2], e4 += 2;
                else {
                  if (!(e4 + 4 < o2 && 2 === a2[e4 + 1])) return 0;
                  i4 = 50331648 | (255 & a2[e4 + 2]) << 16 | (255 & a2[e4 + 3]) << 8 | 255 & a2[e4 + 4], e4 += 4;
                }
                38 === t4 ? s3 = s3 & ~l2 | i4 : r3 = r3 & ~l2 | i4;
              } else if (1 === t4) s3 |= 134217728;
              else if (2 === t4) r3 |= 134217728;
              else if (3 === t4) r3 |= 67108864;
              else if (5 === t4) s3 |= 536870912;
              else if (7 === t4) s3 |= 67108864;
              else if (8 === t4) s3 |= 1073741824;
              else if (9 === t4) s3 |= 2147483648;
              else if (22 === t4) s3 &= -134217729, r3 &= -134217729;
              else if (23 === t4) r3 &= -67108865;
              else if (25 === t4) s3 &= -536870913;
              else if (27 === t4) s3 &= -67108865;
              else if (28 === t4) s3 &= -1073741825;
              else if (29 === t4) s3 &= 2147483647;
              else if (39 === t4) s3 &= ~l2;
              else {
                if (49 !== t4) return 0;
                r3 &= ~l2;
              }
            }
            return this._sgrFg = s3, this._sgrBg = r3, this._csi = 0, c3 + 1;
          }
        }
        t2.GroundRun = b;
      }, 2008(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.lastUsedCell = function(e3, t3) {
          let i3 = 3 * t3 - 3;
          for (; i3 >= 0 && 0 === (e3[i3] ^ r2 | e3[i3 + 1] | e3[i3 + 2]); ) i3 -= 3;
          return i3 / 3 | 0;
        }, t2.recordStyle = function(e3, t3, i3) {
          t3 <= n2 && (u = (0 === e3 ? 0 : 31 * u) + 7 * t3 + i3 | 0, d.fill(i3, e3, t3));
        }, t2.compactIndices = function(e3) {
          const t3 = 255 & (u ^ u >>> 16), i3 = f[t3];
          if (i3 && i3.length === e3) {
            let t4 = 0;
            for (; t4 < e3 && i3[t4] === d[t4]; ) t4++;
            if (t4 === e3) return i3;
          }
          const s3 = d.slice(0, e3);
          return f[t3] = s3, s3;
        }, t2.compactPalette = function(e3, t3) {
          const i3 = 2 * t3;
          let s3 = 0;
          for (let t4 = 0; t4 < i3; t4++) s3 = 31 * s3 + e3[t4] | 0;
          const r3 = 255 & (s3 ^ s3 >>> 16), n3 = p[r3];
          if (n3 && n3.length === i3) {
            let t4 = 0;
            for (; t4 < i3 && n3[t4] === e3[t4]; ) t4++;
            if (t4 === i3) return n3;
          }
          const a2 = e3.slice(0, i3);
          return p[r3] = a2, a2;
        }, t2.packedText = function(e3, t3, i3) {
          return s2.isFastPathOn && t3 <= n2 ? i3 ? _(e3, t3) : l(e3, t3) : null;
        }, t2.sameStyleEnd = g, t2.isWideRun = v, t2.packUniform = function(e3, t3, i3) {
          const r3 = e3._data;
          if (!s2.isFastPathOn || t3 > n2 || 268435456 & r3[2]) return 0;
          const a2 = g(r3, 0, t3);
          return a2 < t3 ? a2 : (e3._compactChars = v() ? _(r3, t3) : l(r3, t3), e3._compactFg = r3[1], e3._compactBg = r3[2], e3._data = i3, e3._combined = void 0, e3._extendedAttrs = void 0, e3._cache = "", e3._cacheValid = false, t3);
        }, t2.fillCells = function(e3, t3, i3, r3) {
          const n3 = r3.content, a2 = r3.bg;
          return !s2.isFastPathOn || t3 >= i3 || 2097152 & n3 || 268435456 & a2 ? t3 : (e3._ensureUnpacked(), (function(e4, t4, i4, s3, r4, n4) {
            for (let a3 = t4; a3 < i4; a3 += 3) e4[a3] = s3, e4[a3 + 1] = r4, e4[a3 + 2] = n4;
          })(e3._data, 3 * t3, 3 * i3, 0 | n3, 0 | r3.fg, 0 | a2), i3);
        }, t2.movePlainCells = function(e3, t3, i3, r3) {
          return !(!s2.isFastPathOn || void 0 !== e3._combined || void 0 !== e3._extendedAttrs) && (e3._ensureUnpacked(), e3._data.copyWithin(3 * t3, 3 * i3, 3 * (i3 + r3)), true);
        };
        const s2 = i2(7566), r2 = 4194304, n2 = 1024, a = Buffer.allocUnsafeSlow(n2), o = new Uint16Array(n2), h = Buffer.from(o.buffer);
        let c2 = 0;
        function l(e3, t3) {
          const i3 = a;
          for (let s3 = 0, r3 = 0; s3 < t3; s3++, r3 += 3) i3[s3] = e3[r3];
          return i3.latin1Slice(0, t3);
        }
        function _(e3, t3) {
          const i3 = o;
          for (let s3 = 0, r3 = 0; s3 < t3; s3++, r3 += 3) i3[s3] = e3[r3];
          return h.ucs2Slice(0, 2 * t3);
        }
        const d = new Uint8Array(n2);
        let u = 0;
        const f = [], p = [];
        function g(e3, t3, i3) {
          const s3 = e3[3 * t3 + 1], n3 = e3[3 * t3 + 2];
          let a2 = 0, o2 = t3;
          for (let h2 = 3 * t3; o2 < i3; o2++, h2 += 3) {
            const t4 = e3[h2];
            if (e3[h2 + 1] !== s3 || e3[h2 + 2] !== n3 || (-65536 & t4) !== r2) break;
            a2 |= t4;
          }
          return c2 = a2, o2;
        }
        function v() {
          return !!(65280 & c2);
        }
      }, 1190(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.borrowParseBuffer = function(e3) {
          if (s2.isFastPathOn && e3 > 16384 && n2.length >= e3) {
            const e4 = n2;
            return n2 = r2, e4;
          }
          return new Uint32Array(Math.max(4096, e3));
        }, t2.releaseParseBuffer = function(e3) {
          return !s2.isFastPathOn || e3.length <= 16384 ? e3 : (e3.length > n2.length && (n2 = e3.fill(0)), r2);
        };
        const s2 = i2(7566), r2 = new Uint32Array(0);
        let n2 = r2;
      }, 726(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.Utf8ToUtf32 = t2.StringToUtf32 = void 0, t2.stringFromCodePoint = function(e3) {
          return e3 > 65535 ? (e3 -= 65536, String.fromCharCode(55296 + (e3 >> 10)) + String.fromCharCode(e3 % 1024 + 56320)) : String.fromCharCode(e3);
        }, t2.utf32ToString = function(e3, t3 = 0, i2 = e3.length) {
          let s2 = "";
          for (let r2 = t3; r2 < i2; ++r2) {
            let t4 = e3[r2];
            t4 > 65535 ? (t4 -= 65536, s2 += String.fromCharCode(55296 + (t4 >> 10)) + String.fromCharCode(t4 % 1024 + 56320)) : s2 += String.fromCharCode(t4);
          }
          return s2;
        }, t2.StringToUtf32 = class {
          constructor() {
            this._interim = 0;
          }
          get hasPendingHighSurrogate() {
            return 0 !== this._interim;
          }
          clear() {
            this._interim = 0;
          }
          decode(e3, t3) {
            const i2 = e3.length;
            if (!i2) return 0;
            let s2 = 0, r2 = 0;
            if (this._interim) {
              const i3 = e3.charCodeAt(r2++);
              56320 <= i3 && i3 <= 57343 ? t3[s2++] = 1024 * (this._interim - 55296) + i3 - 56320 + 65536 : (t3[s2++] = this._interim, t3[s2++] = i3), this._interim = 0;
            }
            for (let n2 = r2; n2 < i2; ++n2) {
              const r3 = e3.charCodeAt(n2);
              if (55296 <= r3 && r3 <= 56319) {
                if (++n2 >= i2) return this._interim = r3, s2;
                const a = e3.charCodeAt(n2);
                56320 <= a && a <= 57343 ? t3[s2++] = 1024 * (r3 - 55296) + a - 56320 + 65536 : (t3[s2++] = r3, t3[s2++] = a);
                continue;
              }
              65279 !== r3 && (t3[s2++] = r3);
            }
            return s2;
          }
        }, t2.Utf8ToUtf32 = class {
          constructor() {
            this.interim = new Uint8Array(3);
          }
          clear() {
            this.interim.fill(0);
          }
          decode(e3, t3) {
            const i2 = e3.length;
            if (!i2) return 0;
            let s2, r2, n2, a, o, h = 0, c2 = 0;
            if (this.interim[0]) {
              let s3 = false, r3 = this.interim[0];
              r3 &= 192 == (224 & r3) ? 31 : 224 == (240 & r3) ? 15 : 7;
              let n3, a2 = 0;
              for (; (n3 = this.interim[++a2]) && a2 < 4; ) r3 <<= 6, r3 |= 63 & n3;
              const o2 = 192 == (224 & this.interim[0]) ? 2 : 224 == (240 & this.interim[0]) ? 3 : 4, l2 = o2 - a2;
              for (; c2 < l2; ) {
                if (c2 >= i2) return 0;
                if (n3 = e3[c2++], 128 != (192 & n3)) {
                  c2--, s3 = true;
                  break;
                }
                this.interim[a2++] = n3, r3 <<= 6, r3 |= 63 & n3;
              }
              s3 || (2 === o2 ? r3 < 128 ? c2-- : t3[h++] = r3 : 3 === o2 ? r3 < 2048 || r3 >= 55296 && r3 <= 57343 || 65279 === r3 || (t3[h++] = r3) : r3 < 65536 || r3 > 1114111 || (t3[h++] = r3)), this.interim.fill(0);
            }
            const l = i2 - 4;
            let _ = c2;
            for (; _ < i2; ) {
              for (; !(!(_ < l) || 128 & (s2 = e3[_]) || 128 & (r2 = e3[_ + 1]) || 128 & (n2 = e3[_ + 2]) || 128 & (a = e3[_ + 3])); ) t3[h++] = s2, t3[h++] = r2, t3[h++] = n2, t3[h++] = a, _ += 4;
              if (s2 = e3[_++], s2 < 128) t3[h++] = s2;
              else if (192 == (224 & s2)) {
                if (_ >= i2) return this.interim[0] = s2, h;
                if (r2 = e3[_++], 128 != (192 & r2)) {
                  _--;
                  continue;
                }
                if (o = (31 & s2) << 6 | 63 & r2, o < 128) {
                  _--;
                  continue;
                }
                t3[h++] = o;
              } else if (224 == (240 & s2)) {
                if (_ >= i2) return this.interim[0] = s2, h;
                if (r2 = e3[_++], 128 != (192 & r2)) {
                  _--;
                  continue;
                }
                if (_ >= i2) return this.interim[0] = s2, this.interim[1] = r2, h;
                if (n2 = e3[_++], 128 != (192 & n2)) {
                  _--;
                  continue;
                }
                if (o = (15 & s2) << 12 | (63 & r2) << 6 | 63 & n2, o < 2048 || o >= 55296 && o <= 57343 || 65279 === o) continue;
                t3[h++] = o;
              } else if (240 == (248 & s2)) {
                if (_ >= i2) return this.interim[0] = s2, h;
                if (r2 = e3[_++], 128 != (192 & r2)) {
                  _--;
                  continue;
                }
                if (_ >= i2) return this.interim[0] = s2, this.interim[1] = r2, h;
                if (n2 = e3[_++], 128 != (192 & n2)) {
                  _--;
                  continue;
                }
                if (_ >= i2) return this.interim[0] = s2, this.interim[1] = r2, this.interim[2] = n2, h;
                if (a = e3[_++], 128 != (192 & a)) {
                  _--;
                  continue;
                }
                if (o = (7 & s2) << 18 | (63 & r2) << 12 | (63 & n2) << 6 | 63 & a, o < 65536 || o > 1114111) continue;
                t3[h++] = o;
              }
            }
            return h;
          }
        };
      }, 7428(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.UnicodeV6 = void 0;
        const s2 = i2(6415), r2 = [[768, 879], [1155, 1158], [1160, 1161], [1425, 1469], [1471, 1471], [1473, 1474], [1476, 1477], [1479, 1479], [1536, 1539], [1552, 1557], [1611, 1630], [1648, 1648], [1750, 1764], [1767, 1768], [1770, 1773], [1807, 1807], [1809, 1809], [1840, 1866], [1958, 1968], [2027, 2035], [2305, 2306], [2364, 2364], [2369, 2376], [2381, 2381], [2385, 2388], [2402, 2403], [2433, 2433], [2492, 2492], [2497, 2500], [2509, 2509], [2530, 2531], [2561, 2562], [2620, 2620], [2625, 2626], [2631, 2632], [2635, 2637], [2672, 2673], [2689, 2690], [2748, 2748], [2753, 2757], [2759, 2760], [2765, 2765], [2786, 2787], [2817, 2817], [2876, 2876], [2879, 2879], [2881, 2883], [2893, 2893], [2902, 2902], [2946, 2946], [3008, 3008], [3021, 3021], [3134, 3136], [3142, 3144], [3146, 3149], [3157, 3158], [3260, 3260], [3263, 3263], [3270, 3270], [3276, 3277], [3298, 3299], [3393, 3395], [3405, 3405], [3530, 3530], [3538, 3540], [3542, 3542], [3633, 3633], [3636, 3642], [3655, 3662], [3761, 3761], [3764, 3769], [3771, 3772], [3784, 3789], [3864, 3865], [3893, 3893], [3895, 3895], [3897, 3897], [3953, 3966], [3968, 3972], [3974, 3975], [3984, 3991], [3993, 4028], [4038, 4038], [4141, 4144], [4146, 4146], [4150, 4151], [4153, 4153], [4184, 4185], [4448, 4607], [4959, 4959], [5906, 5908], [5938, 5940], [5970, 5971], [6002, 6003], [6068, 6069], [6071, 6077], [6086, 6086], [6089, 6099], [6109, 6109], [6155, 6157], [6313, 6313], [6432, 6434], [6439, 6440], [6450, 6450], [6457, 6459], [6679, 6680], [6912, 6915], [6964, 6964], [6966, 6970], [6972, 6972], [6978, 6978], [7019, 7027], [7616, 7626], [7678, 7679], [8203, 8207], [8234, 8238], [8288, 8291], [8298, 8303], [8400, 8431], [12330, 12335], [12441, 12442], [43014, 43014], [43019, 43019], [43045, 43046], [64286, 64286], [65024, 65039], [65056, 65059], [65279, 65279], [65529, 65531]], n2 = [[68097, 68099], [68101, 68102], [68108, 68111], [68152, 68154], [68159, 68159], [119143, 119145], [119155, 119170], [119173, 119179], [119210, 119213], [119362, 119364], [917505, 917505], [917536, 917631], [917760, 917999]];
        let a;
        t2.UnicodeV6 = class {
          constructor() {
            if (this.version = "6", !a) {
              a = new Uint8Array(65536), a.fill(1), a[0] = 0, a.fill(0, 1, 32), a.fill(0, 127, 160), a.fill(2, 4352, 4448), a[9001] = 2, a[9002] = 2, a.fill(2, 11904, 42192), a[12351] = 1, a.fill(2, 44032, 55204), a.fill(2, 63744, 64256), a.fill(2, 65040, 65050), a.fill(2, 65072, 65136), a.fill(2, 65280, 65377), a.fill(2, 65504, 65511);
              for (let e3 = 0; e3 < r2.length; ++e3) a.fill(0, r2[e3][0], r2[e3][1] + 1);
            }
          }
          wcwidth(e3) {
            return e3 < 32 ? 0 : e3 < 127 ? 1 : e3 < 65536 ? a[e3] : (function(e4, t3) {
              let i3, s3 = 0, r3 = t3.length - 1;
              if (e4 < t3[0][0] || e4 > t3[r3][1]) return false;
              for (; r3 >= s3; ) if (i3 = s3 + r3 >> 1, e4 > t3[i3][1]) s3 = i3 + 1;
              else {
                if (!(e4 < t3[i3][0])) return true;
                r3 = i3 - 1;
              }
              return false;
            })(e3, n2) ? 0 : e3 >= 131072 && e3 <= 196605 || e3 >= 196608 && e3 <= 262141 ? 2 : 1;
          }
          charProperties(e3, t3) {
            let i3 = this.wcwidth(e3), r3 = 0 === i3 && 0 !== t3;
            if (r3) {
              const e4 = s2.UnicodeService.extractWidth(t3);
              0 === e4 ? r3 = false : e4 > i3 && (i3 = e4);
            }
            return s2.UnicodeService.createPropertyValue(0, i3, r3);
          }
        };
      }, 3562(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.WriteBuffer = t2.WriteNotificationError = void 0;
        const s2 = i2(3132), r2 = i2(4812), n2 = i2(8636);
        class a {
          constructor() {
            this._id = 0;
          }
          cancelAndSet(e3) {
            this.cancel(), a._channel || (a._channel = new window.MessageChannel(), a._channel.port1.onmessage = ({ data: e4 }) => {
              const t3 = a._pending.get(e4);
              a._pending.delete(e4), t3?.();
            }), this._id = ++a._nextId, a._pending.set(this._id, e3), a._channel.port2.postMessage(this._id);
          }
          cancel() {
            a._pending.delete(this._id);
          }
          dispose() {
            this.cancel();
            const e3 = a._channel;
            e3 && 0 === a._pending.size && (e3.port1.close(), e3.port2.close(), a._channel = void 0);
          }
        }
        a._pending = /* @__PURE__ */ new Map(), a._nextId = 0;
        class o {
          constructor(e3) {
            this.error = e3;
          }
        }
        t2.WriteNotificationError = o;
        class h extends r2.Disposable {
          constructor(e3) {
            super(), this._action = e3, this._writeBuffer = [], this._callbacks = [], this._pendingData = 0, this._bufferOffset = 0, this._blockSyncDrain = false, this._syncCalls = 0, this._didUserInput = false, this._isAwaitingAsyncHandler = false, this._innerWriteTimer = this._register(new s2.TimeoutTimer()), this._onWriteParsed = this._register(new n2.Emitter()), this.onWriteParsed = this._onWriteParsed.event, this._register((0, r2.toDisposable)(() => {
              this._resetQueue();
            }));
          }
          handleUserInput() {
            this._didUserInput = true;
          }
          flushSyncAttempt() {
            this._drainSync(true);
          }
          _drainSync(e3) {
            if (this._store.isDisposed || this._blockSyncDrain || this._isAwaitingAsyncHandler) return;
            const t3 = e3 ? performance.now() : 0;
            let i3 = false;
            for (; this._bufferOffset < this._writeBuffer.length && this._processChunk(t3, true); ) i3 = true;
            this._isAwaitingAsyncHandler || (e3 && this._innerWriteTimer.cancel(), this._resetQueue()), e3 && i3 && this._onWriteParsed.fire();
          }
          _processChunk(e3, t3, i3) {
            const s3 = this._writeBuffer[this._bufferOffset];
            this._blockSyncDrain = true;
            let r3 = false;
            try {
              const n3 = this._action(s3, i3);
              if (n3) return this._resumeAfterAsyncHandler(n3, e3 || performance.now()), false;
              const a2 = this._callbacks[this._bufferOffset++];
              return this._pendingData -= s3.length, r3 = true, this._blockSyncDrain = t3, a2 && a2(), true;
            } catch (e4) {
              if (!r3) {
                const i4 = this._callbacks[this._bufferOffset++];
                this._pendingData -= s3.length;
                const r4 = e4 instanceof o ? e4 : void 0;
                try {
                  if (r4) {
                    if (this._blockSyncDrain = t3, i4?.(), this.reportWriteError) return this.reportWriteError(r4.error, "notification"), true;
                  } else try {
                    this.reportWriteError?.(e4, "discard");
                  } finally {
                    i4?.onWriteFailure?.(e4);
                  }
                } catch {
                }
                r4 && (e4 = r4.error);
              }
              throw this._isAwaitingAsyncHandler || (this._bufferOffset < this._writeBuffer.length ? this._scheduleInnerWrite() : this._resetQueue()), e4;
            } finally {
              this._blockSyncDrain = false;
            }
          }
          _resetQueue() {
            this._pendingData = 0, this._bufferOffset = 0, this._syncCalls = 0, this._writeBuffer.length = 0, this._callbacks.length = 0;
          }
          writeSync(e3, t3) {
            this._store.isDisposed || (void 0 !== t3 && this._blockSyncDrain && this._syncCalls > t3 ? this._syncCalls = 0 : (this._pendingData += e3.length, this._writeBuffer.push(e3), this._callbacks.push(void 0), this._isAwaitingAsyncHandler || (this._syncCalls = this._blockSyncDrain ? this._syncCalls + 1 : 1, this._drainSync(false))));
          }
          write(e3, t3) {
            if (!this._store.isDisposed) {
              if (this._pendingData > 5e7) throw new Error("write data discarded, use flow control to avoid losing data");
              if (!this._writeBuffer.length) {
                if (this._bufferOffset = 0, this._didUserInput) return this._didUserInput = false, this._pendingData += e3.length, this._writeBuffer.push(e3), this._callbacks.push(t3), void this._innerWrite();
                this._scheduleInnerWrite();
              }
              this._pendingData += e3.length, this._writeBuffer.push(e3), this._callbacks.push(t3);
            }
          }
          _scheduleInnerWrite(e3 = 0, t3 = true) {
            this._store.isDisposed || this._innerWriteTimer.cancelAndSet(() => this._innerWrite(e3, t3), 0);
          }
          _innerWrite(e3 = 0, t3 = true) {
            if (this._store.isDisposed) return;
            this._isAwaitingAsyncHandler = false;
            const i3 = e3 || performance.now();
            for (; this._writeBuffer.length > this._bufferOffset; ) {
              if (!this._processChunk(i3, false, t3) || this._isAwaitingAsyncHandler) return;
              if (performance.now() - i3 >= 12) break;
            }
            this._writeBuffer.length > this._bufferOffset ? (this._bufferOffset > 50 && (this._writeBuffer = this._writeBuffer.slice(this._bufferOffset), this._callbacks = this._callbacks.slice(this._bufferOffset), this._bufferOffset = 0), this._scheduleInnerWrite()) : this._resetQueue(), this._onWriteParsed.fire();
          }
          _resumeAfterAsyncHandler(e3, t3) {
            this._innerWriteTimer.cancel(), this._isAwaitingAsyncHandler = true, e3.catch((e4) => (queueMicrotask(() => {
              throw e4;
            }), Promise.resolve(false))).then((e4) => {
              this._store.isDisposed || (performance.now() - t3 >= 12 ? this._scheduleInnerWrite(0, e4) : this._innerWrite(t3, e4));
            });
          }
        }
        t2.WriteBuffer = h;
      }, 8693(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.parseColor = function(e3) {
          if (!e3) return;
          let t3 = e3.toLowerCase();
          if (t3.startsWith("rgb:")) {
            t3 = t3.slice(4);
            const e4 = i2.exec(t3);
            if (e4) {
              const t4 = e4[1] ? 15 : e4[4] ? 255 : e4[7] ? 4095 : 65535;
              return [Math.round(parseInt(e4[1] || e4[4] || e4[7] || e4[10], 16) / t4 * 255), Math.round(parseInt(e4[2] || e4[5] || e4[8] || e4[11], 16) / t4 * 255), Math.round(parseInt(e4[3] || e4[6] || e4[9] || e4[12], 16) / t4 * 255)];
            }
          } else if (t3.startsWith("#") && (t3 = t3.slice(1), s2.exec(t3) && [3, 6, 9, 12].includes(t3.length))) {
            const e4 = t3.length / 3, i3 = [0, 0, 0];
            for (let s3 = 0; s3 < 3; ++s3) {
              const r3 = parseInt(t3.slice(e4 * s3, e4 * s3 + e4), 16);
              i3[s3] = 1 === e4 ? r3 << 4 : 2 === e4 ? r3 : 3 === e4 ? r3 >> 4 : r3 >> 8;
            }
            return i3;
          }
        }, t2.toRgbString = function(e3, t3 = 16) {
          const [i3, s3, n2] = e3;
          return `rgb:${r2(i3, t3)}/${r2(s3, t3)}/${r2(n2, t3)}`;
        };
        const i2 = /^([\da-f])\/([\da-f])\/([\da-f])$|^([\da-f]{2})\/([\da-f]{2})\/([\da-f]{2})$|^([\da-f]{3})\/([\da-f]{3})\/([\da-f]{3})$|^([\da-f]{4})\/([\da-f]{4})\/([\da-f]{4})$/, s2 = /^[\da-f]+$/;
        function r2(e3, t3) {
          const i3 = e3.toString(16), s3 = i3.length < 2 ? "0" + i3 : i3;
          switch (t3) {
            case 4:
              return i3[0];
            case 8:
              return s3;
            case 12:
              return (s3 + s3).slice(0, 3);
            default:
              return s3 + s3;
          }
        }
      }, 2607(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.ApcHandler = t2.ApcParser = void 0;
        const s2 = i2(726), r2 = i2(4220), n2 = [];
        t2.ApcParser = class {
          constructor() {
            this._handlers = /* @__PURE__ */ Object.create(null), this._active = n2, this._ident = 0, this._handlerFb = () => {
            }, this._stack = { paused: false, loopPosition: 0, fallThrough: false };
          }
          registerHandler(e3, t3) {
            this._handlers[e3] ??= [];
            const i3 = this._handlers[e3];
            return i3.push(t3), { dispose: () => {
              const e4 = i3.indexOf(t3);
              -1 !== e4 && i3.splice(e4, 1);
            } };
          }
          clearHandler(e3) {
            this._handlers[e3] && delete this._handlers[e3];
          }
          setHandlerFallback(e3) {
            this._handlerFb = e3;
          }
          dispose() {
            this._handlers = /* @__PURE__ */ Object.create(null), this._handlerFb = () => {
            }, this._active = n2;
          }
          reset(e3 = false) {
            if (this._active.length) for (let t3 = this._stack.paused ? this._stack.loopPosition - 1 : this._active.length - 1; t3 >= 0; --t3) try {
              this._active[t3].end(false);
            } catch (t4) {
              if (!e3) throw t4;
            }
            this._stack.paused = false, this._active = n2, this._ident = 0;
          }
          start(e3) {
            if (this.reset(), this._ident = e3, this._active = this._handlers[e3] || n2, this._active.length) for (let e4 = this._active.length - 1; e4 >= 0; e4--) this._active[e4].start();
            else this._handlerFb(this._ident, "START");
          }
          put(e3, t3, i3) {
            if (this._active.length) for (let s3 = this._active.length - 1; s3 >= 0; s3--) this._active[s3].put(e3, t3, i3);
            else this._handlerFb(this._ident, "PUT", (0, s2.utf32ToString)(e3, t3, i3));
          }
          end(e3, t3 = true) {
            if (this._active.length) {
              let i3 = false, s3 = this._active.length - 1, r3 = false;
              if (this._stack.paused && (s3 = this._stack.loopPosition - 1, i3 = t3, r3 = this._stack.fallThrough, this._stack.paused = false), !r3 && false === i3) {
                for (; s3 >= 0 && (i3 = this._active[s3].end(e3), true !== i3); s3--) if (i3 instanceof Promise) return this._stack.paused = true, this._stack.loopPosition = s3, this._stack.fallThrough = false, i3;
                s3--;
              }
              for (; s3 >= 0; s3--) if (i3 = this._active[s3].end(false), i3 instanceof Promise) return this._stack.paused = true, this._stack.loopPosition = s3, this._stack.fallThrough = true, i3;
            } else this._handlerFb(this._ident, "END", e3);
            this._active = n2, this._ident = 0;
          }
        };
        class a {
          constructor(e3) {
            this._handler = e3, this._data = new r2.LimitedStringBuilder(a._payloadLimit), this._hitLimit = false;
          }
          start() {
            this._data.reset(), this._hitLimit = false;
          }
          put(e3, t3, i3) {
            this._hitLimit || this._data.append((0, s2.utf32ToString)(e3, t3, i3)) && (this._hitLimit = true);
          }
          end(e3) {
            let t3 = false;
            if (this._hitLimit) t3 = false;
            else if (e3 && (t3 = this._handler(this._data.toString()), t3 instanceof Promise)) return t3.then((e4) => (this._data.reset(), this._hitLimit = false, e4));
            return this._data.reset(), this._hitLimit = false, t3;
          }
        }
        t2.ApcHandler = a, a._payloadLimit = 1e7;
      }, 9823(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.DcsHandler = t2.DcsParser = void 0;
        const s2 = i2(726), r2 = i2(7262), n2 = i2(4220), a = [];
        t2.DcsParser = class {
          constructor() {
            this._handlers = /* @__PURE__ */ Object.create(null), this._active = a, this._ident = 0, this._handlerFb = () => {
            }, this._stack = { paused: false, loopPosition: 0, fallThrough: false };
          }
          dispose() {
            this._handlers = /* @__PURE__ */ Object.create(null), this._handlerFb = () => {
            }, this._active = a;
          }
          registerHandler(e3, t3) {
            this._handlers[e3] ??= [];
            const i3 = this._handlers[e3];
            return i3.push(t3), { dispose: () => {
              const e4 = i3.indexOf(t3);
              -1 !== e4 && i3.splice(e4, 1);
            } };
          }
          clearHandler(e3) {
            this._handlers[e3] && delete this._handlers[e3];
          }
          setHandlerFallback(e3) {
            this._handlerFb = e3;
          }
          reset(e3 = false) {
            if (this._active.length) for (let t3 = this._stack.paused ? this._stack.loopPosition - 1 : this._active.length - 1; t3 >= 0; --t3) try {
              this._active[t3].unhook(false);
            } catch (t4) {
              if (!e3) throw t4;
            }
            this._stack.paused = false, this._active = a, this._ident = 0;
          }
          hook(e3, t3) {
            if (this.reset(), this._ident = e3, this._active = this._handlers[e3] || a, this._active.length) for (let e4 = this._active.length - 1; e4 >= 0; e4--) this._active[e4].hook(t3);
            else this._handlerFb(this._ident, "HOOK", t3);
          }
          put(e3, t3, i3) {
            if (this._active.length) for (let s3 = this._active.length - 1; s3 >= 0; s3--) this._active[s3].put(e3, t3, i3);
            else this._handlerFb(this._ident, "PUT", (0, s2.utf32ToString)(e3, t3, i3));
          }
          unhook(e3, t3 = true) {
            if (this._active.length) {
              let i3 = false, s3 = this._active.length - 1, r3 = false;
              if (this._stack.paused && (s3 = this._stack.loopPosition - 1, i3 = t3, r3 = this._stack.fallThrough, this._stack.paused = false), !r3 && false === i3) {
                for (; s3 >= 0 && (i3 = this._active[s3].unhook(e3), true !== i3); s3--) if (i3 instanceof Promise) return this._stack.paused = true, this._stack.loopPosition = s3, this._stack.fallThrough = false, i3;
                s3--;
              }
              for (; s3 >= 0; s3--) if (i3 = this._active[s3].unhook(false), i3 instanceof Promise) return this._stack.paused = true, this._stack.loopPosition = s3, this._stack.fallThrough = true, i3;
            } else this._handlerFb(this._ident, "UNHOOK", e3);
            this._active = a, this._ident = 0;
          }
        };
        const o = new r2.Params();
        o.addParam(0);
        class h {
          constructor(e3) {
            this._handler = e3, this._data = new n2.LimitedStringBuilder(h._payloadLimit), this._params = o, this._hitLimit = false;
          }
          hook(e3) {
            this._params = e3.length > 1 || e3.params[0] ? e3.clone() : o, this._data.reset(), this._hitLimit = false;
          }
          put(e3, t3, i3) {
            this._hitLimit || this._data.append((0, s2.utf32ToString)(e3, t3, i3)) && (this._hitLimit = true);
          }
          unhook(e3) {
            let t3 = false;
            if (this._hitLimit) t3 = false;
            else if (e3 && (t3 = this._handler(this._data.toString(), this._params), t3 instanceof Promise)) return t3.then((e4) => (this._params = o, this._data.reset(), this._hitLimit = false, e4));
            return this._params = o, this._data.reset(), this._hitLimit = false, t3;
          }
        }
        t2.DcsHandler = h, h._payloadLimit = 1e7;
      }, 6717(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.EscapeSequenceParser = t2.VT500_TRANSITION_TABLE = t2.TransitionTable = void 0;
        const s2 = i2(4812), r2 = i2(7262), n2 = i2(1346), a = i2(9823), o = i2(2607), h = i2(7566);
        class c2 {
          constructor(e3) {
            this.table = new Uint16Array(e3);
          }
          setDefault(e3, t3) {
            this.table.fill(e3 << 8 | t3);
          }
          add(e3, t3, i3, s3) {
            this.table[t3 << 8 | e3] = i3 << 8 | s3;
          }
          addMany(e3, t3, i3, s3) {
            for (let r3 = 0; r3 < e3.length; r3++) this.table[t3 << 8 | e3[r3]] = i3 << 8 | s3;
          }
        }
        t2.TransitionTable = c2;
        const l = 160;
        t2.VT500_TRANSITION_TABLE = (function() {
          const e3 = new c2(4257), t3 = Array.apply(null, Array(256)).map((e4, t4) => t4), i3 = (e4, i4) => t3.slice(e4, i4), s3 = i3(32, 127), r3 = i3(0, 24);
          r3.push(25), r3.push.apply(r3, i3(28, 32));
          const n3 = i3(0, 17);
          e3.setDefault(1, 0), e3.addMany(s3, 0, 2, 0);
          for (const t4 of n3) e3.addMany([24, 26, 153, 154], t4, 3, 0), e3.addMany(i3(128, 144), t4, 3, 0), e3.addMany(i3(144, 152), t4, 3, 0), e3.add(156, t4, 0, 0), e3.add(27, t4, 11, 1), e3.add(157, t4, 4, 8), e3.addMany([152, 158], t4, 0, 7), e3.add(159, t4, 11, 14), e3.add(155, t4, 11, 3), e3.add(144, t4, 11, 9);
          return e3.addMany(r3, 0, 3, 0), e3.addMany(r3, 1, 3, 1), e3.add(127, 1, 0, 1), e3.addMany(r3, 8, 0, 8), e3.addMany(r3, 3, 3, 3), e3.add(127, 3, 0, 3), e3.addMany(r3, 4, 3, 4), e3.add(127, 4, 0, 4), e3.addMany(r3, 6, 3, 6), e3.addMany(r3, 5, 3, 5), e3.add(127, 5, 0, 5), e3.addMany(r3, 2, 3, 2), e3.add(127, 2, 0, 2), e3.add(93, 1, 4, 8), e3.addMany(s3, 8, 5, 8), e3.add(127, 8, 5, 8), e3.addMany([156, 27, 24, 26, 7], 8, 6, 0), e3.addMany(i3(28, 32), 8, 0, 8), e3.addMany([88, 94], 1, 0, 7), e3.addMany(s3, 7, 0, 7), e3.addMany(r3, 7, 0, 7), e3.add(156, 7, 0, 0), e3.add(127, 7, 0, 7), e3.add(95, 1, 11, 14), e3.addMany(r3, 14, 0, 14), e3.add(127, 14, 0, 14), e3.addMany(i3(32, 48), 14, 9, 15), e3.addMany(i3(48, 127), 14, 15, 16), e3.addMany(i3(48, 127), 15, 15, 16), e3.addMany(r3, 15, 0, 15), e3.addMany(i3(32, 48), 15, 9, 15), e3.add(127, 15, 0, 15), e3.addMany(s3, 16, 16, 16), e3.addMany(r3, 16, 0, 16), e3.addMany(i3(8, 14), 16, 16, 16), e3.add(127, 16, 0, 16), e3.addMany([27, 156, 24, 26], 16, 17, 0), e3.add(91, 1, 11, 3), e3.addMany(i3(64, 127), 3, 7, 0), e3.addMany(i3(48, 60), 3, 8, 4), e3.addMany([60, 61, 62, 63], 3, 9, 4), e3.addMany(i3(48, 60), 4, 8, 4), e3.addMany(i3(64, 127), 4, 7, 0), e3.addMany([60, 61, 62, 63], 4, 0, 6), e3.addMany(i3(32, 64), 6, 0, 6), e3.add(127, 6, 0, 6), e3.addMany(i3(64, 127), 6, 0, 0), e3.addMany(i3(32, 48), 3, 9, 5), e3.addMany(i3(32, 48), 5, 9, 5), e3.addMany(i3(48, 64), 5, 0, 6), e3.addMany(i3(64, 127), 5, 7, 0), e3.addMany(i3(32, 48), 4, 9, 5), e3.addMany(i3(32, 48), 1, 9, 2), e3.addMany(i3(32, 48), 2, 9, 2), e3.addMany(i3(48, 127), 2, 10, 0), e3.addMany(i3(48, 80), 1, 10, 0), e3.addMany(i3(81, 88), 1, 10, 0), e3.addMany([89, 90, 92], 1, 10, 0), e3.addMany(i3(96, 127), 1, 10, 0), e3.add(80, 1, 11, 9), e3.addMany(r3, 9, 0, 9), e3.add(127, 9, 0, 9), e3.addMany(i3(32, 48), 9, 9, 12), e3.addMany(i3(48, 60), 9, 8, 10), e3.addMany([60, 61, 62, 63], 9, 9, 10), e3.addMany(r3, 11, 0, 11), e3.addMany(i3(32, 128), 11, 0, 11), e3.addMany(r3, 10, 0, 10), e3.add(127, 10, 0, 10), e3.addMany(i3(48, 60), 10, 8, 10), e3.addMany([60, 61, 62, 63], 10, 0, 11), e3.addMany(i3(32, 48), 10, 9, 12), e3.addMany(r3, 12, 0, 12), e3.add(127, 12, 0, 12), e3.addMany(i3(32, 48), 12, 9, 12), e3.addMany(i3(48, 64), 12, 0, 11), e3.addMany(i3(64, 127), 12, 12, 13), e3.addMany(i3(64, 127), 10, 12, 13), e3.addMany(i3(64, 127), 9, 12, 13), e3.addMany(r3, 13, 13, 13), e3.addMany(s3, 13, 13, 13), e3.add(127, 13, 0, 13), e3.addMany([27, 156, 24, 26], 13, 14, 0), e3.add(l, 0, 2, 0), e3.add(l, 8, 5, 8), e3.add(l, 6, 0, 6), e3.add(l, 11, 0, 11), e3.add(l, 13, 13, 13), e3.add(l, 16, 16, 16), e3;
        })();
        class _ extends s2.Disposable {
          constructor(e3 = t2.VT500_TRANSITION_TABLE) {
            super(), this._transitions = e3, this._parseStack = { state: 0, handlers: [], handlerPos: 0, transition: 0, chunkPos: 0 }, this.initialState = 0, this.currentState = this.initialState, this._params = new r2.Params(), this._params.addParam(0), this._collect = 0, this.precedingJoinState = 0, this._printHandlerFb = (e4, t3, i3) => {
            }, this._executeHandlerFb = (e4) => {
            }, this._csiHandlerFb = (e4, t3) => {
            }, this._escHandlerFb = (e4) => {
            }, this._errorHandlerFb = (e4) => e4, this._printHandler = this._printHandlerFb, this._executeHandlers = /* @__PURE__ */ Object.create(null), this._executeHandlersArr = new Array(24).fill(void 0), this._csiHandlers = /* @__PURE__ */ Object.create(null), this._escHandlers = /* @__PURE__ */ Object.create(null), this._register((0, s2.toDisposable)(() => {
              this._csiHandlers = /* @__PURE__ */ Object.create(null), this._executeHandlers = /* @__PURE__ */ Object.create(null), this._executeHandlersArr = new Array(24).fill(void 0), this._escHandlers = /* @__PURE__ */ Object.create(null);
            })), this._oscParser = this._register(new n2.OscParser()), this._dcsParser = this._register(new a.DcsParser()), this._apcParser = this._register(new o.ApcParser()), this._errorHandler = this._errorHandlerFb, this.registerEscHandler({ final: "\\" }, () => true);
          }
          _identifier(e3, t3 = [64, 126]) {
            let i3 = 0;
            if (e3.prefix) {
              if (e3.prefix.length > 1) throw new Error("only one byte as prefix supported");
              if (i3 = e3.prefix.charCodeAt(0), i3 < 60 || i3 > 63) throw new Error("prefix must be in range 0x3c .. 0x3f");
            }
            if (e3.intermediates) {
              if (e3.intermediates.length > 2) throw new Error("only two bytes as intermediates are supported");
              for (let t4 = 0; t4 < e3.intermediates.length; ++t4) {
                const s4 = e3.intermediates.charCodeAt(t4);
                if (32 > s4 || s4 > 47) throw new Error("intermediate must be in range 0x20 .. 0x2f");
                i3 <<= 8, i3 |= s4;
              }
            }
            if (1 !== e3.final.length) throw new Error("final must be a single byte");
            const s3 = e3.final.charCodeAt(0);
            if (t3[0] > s3 || s3 > t3[1]) throw new Error(`final must be in range ${t3[0]} .. ${t3[1]}`);
            return i3 <<= 8, i3 |= s3, i3;
          }
          identToString(e3) {
            const t3 = [];
            for (; e3; ) t3.push(String.fromCharCode(255 & e3)), e3 >>= 8;
            return t3.reverse().join("");
          }
          setPrintHandler(e3) {
            this._printHandler = e3;
          }
          clearPrintHandler() {
            this._printHandler = this._printHandlerFb;
          }
          registerEscHandler(e3, t3) {
            const i3 = this._identifier(e3, [48, 126]);
            this._escHandlers[i3] ??= [];
            const s3 = this._escHandlers[i3];
            return s3.push(t3), this.hasOnlyBuiltins = false, { dispose: () => {
              const e4 = s3.indexOf(t3);
              -1 !== e4 && s3.splice(e4, 1);
            } };
          }
          clearEscHandler(e3) {
            this._escHandlers[this._identifier(e3, [48, 126])] && delete this._escHandlers[this._identifier(e3, [48, 126])], this.hasOnlyBuiltins = false;
          }
          setEscHandlerFallback(e3) {
            this._escHandlerFb = e3;
          }
          setExecuteHandler(e3, t3) {
            const i3 = e3.charCodeAt(0);
            this._executeHandlers[i3] = t3, i3 < 24 && (this._executeHandlersArr[i3] = t3);
          }
          clearExecuteHandler(e3) {
            const t3 = e3.charCodeAt(0);
            this._executeHandlers[t3] && delete this._executeHandlers[t3], t3 < 24 && (this._executeHandlersArr[t3] = void 0);
          }
          setExecuteHandlerFallback(e3) {
            this._executeHandlerFb = e3;
          }
          registerCsiHandler(e3, t3) {
            const i3 = this._identifier(e3);
            this._csiHandlers[i3] ??= [];
            const s3 = this._csiHandlers[i3];
            return s3.push(t3), this.hasOnlyBuiltins = false, { dispose: () => {
              const e4 = s3.indexOf(t3);
              -1 !== e4 && s3.splice(e4, 1);
            } };
          }
          clearCsiHandler(e3) {
            this._csiHandlers[this._identifier(e3)] && delete this._csiHandlers[this._identifier(e3)], this.hasOnlyBuiltins = false;
          }
          setCsiHandlerFallback(e3) {
            this._csiHandlerFb = e3;
          }
          registerDcsHandler(e3, t3) {
            return this._dcsParser.registerHandler(this._identifier(e3), t3);
          }
          clearDcsHandler(e3) {
            this._dcsParser.clearHandler(this._identifier(e3));
          }
          setDcsHandlerFallback(e3) {
            this._dcsParser.setHandlerFallback(e3);
          }
          registerOscHandler(e3, t3) {
            return this._oscParser.registerHandler(e3, t3);
          }
          clearOscHandler(e3) {
            this._oscParser.clearHandler(e3);
          }
          setOscHandlerFallback(e3) {
            this._oscParser.setHandlerFallback(e3);
          }
          registerApcHandler(e3, t3) {
            return e3.prefix = void 0, this._apcParser.registerHandler(this._identifier(e3, [48, 126]), t3);
          }
          clearApcHandler(e3) {
            e3.prefix = void 0, this._apcParser.clearHandler(this._identifier(e3, [48, 126]));
          }
          setApcHandlerFallback(e3) {
            this._apcParser.setHandlerFallback(e3);
          }
          setErrorHandler(e3) {
            this._errorHandler = e3;
          }
          clearErrorHandler() {
            this._errorHandler = this._errorHandlerFb;
          }
          reset(e3 = false) {
            this.currentState = this.initialState, this._oscParser.reset(e3), this._dcsParser.reset(e3), this._apcParser.reset(e3), this._params.resetZdm(), this._collect = 0, this.precedingJoinState = 0, 0 !== this._parseStack.state && (this._parseStack.state = e3 ? 0 : 2, this._parseStack.handlers = []);
          }
          _preserveStack(e3, t3, i3, s3, r3) {
            this._parseStack.state = e3, this._parseStack.handlers = t3, this._parseStack.handlerPos = i3, this._parseStack.transition = s3, this._parseStack.chunkPos = r3;
          }
          parse(e3, t3, i3) {
            let s3, r3, n3, a2 = 0;
            if (this._parseStack.state) if (2 === this._parseStack.state) this._parseStack.state = 0, a2 = this._parseStack.chunkPos + 1;
            else {
              if (void 0 === i3 || 1 === this._parseStack.state) throw this._parseStack.state = 1, new Error("improper continuation due to previous async handler, giving up parsing");
              const t4 = this._parseStack.handlers;
              let r4 = this._parseStack.handlerPos - 1;
              switch (this._parseStack.state) {
                case 3:
                  if (false === i3 && r4 > -1) {
                    for (; r4 >= 0 && (n3 = t4[r4](this._params), true !== n3); r4--) if (n3 instanceof Promise) return this._parseStack.handlerPos = r4, n3;
                  }
                  this._parseStack.handlers = [];
                  break;
                case 4:
                  if (false === i3 && r4 > -1) {
                    for (; r4 >= 0 && (n3 = t4[r4](), true !== n3); r4--) if (n3 instanceof Promise) return this._parseStack.handlerPos = r4, n3;
                  }
                  this._parseStack.handlers = [];
                  break;
                case 6:
                  if (s3 = e3[this._parseStack.chunkPos], n3 = this._dcsParser.unhook(24 !== s3 && 26 !== s3, i3), n3) return n3;
                  27 === s3 && (this._parseStack.transition |= 1), this._params.resetZdm(), this._collect = 0;
                  break;
                case 5:
                  if (s3 = e3[this._parseStack.chunkPos], n3 = this._oscParser.end(24 !== s3 && 26 !== s3, i3), n3) return n3;
                  27 === s3 && (this._parseStack.transition |= 1), this._params.resetZdm(), this._collect = 0;
                  break;
                case 7:
                  if (s3 = e3[this._parseStack.chunkPos], n3 = this._apcParser.end(24 !== s3 && 26 !== s3, i3), n3) return n3;
                  27 === s3 && (this._parseStack.transition |= 1), this._params.resetZdm(), this._collect = 0;
              }
              this._parseStack.state = 0, a2 = this._parseStack.chunkPos + 1, this.precedingJoinState = 0, this.currentState = 255 & this._parseStack.transition;
            }
            for (let i4 = a2; i4 < t3; ++i4) {
              if (s3 = e3[i4], h.isFastPathOn && 0 === this.currentState && this.groundRun && (s3 >= 32 || 27 === s3 && i4 + 2 < t3 && (91 !== e3[i4 + 1] || 63 !== e3[i4 + 2]))) {
                const s4 = this.groundRun(e3, i4, t3);
                if (s4 > i4) {
                  i4 = s4 - 1;
                  continue;
                }
              }
              if (s3 < 24 && this.currentState <= 6) (this._executeHandlersArr[s3] ?? this._executeHandlerFb)(s3), this.precedingJoinState = 0;
              else {
                if (27 === s3 && this.currentState < 8 && i4 + 2 < t3 && 91 === e3[i4 + 1]) {
                  this._params.resetZdm(), this._collect = 0;
                  let s4 = i4 + 2, a3 = e3[s4];
                  if (a3 >= 60 && a3 <= 63 && (this._collect = a3, s4++), h.isFastPathOn) {
                    const i5 = Math.min(s4 + 4, t3);
                    let r4 = 0;
                    for (; s4 < i5; s4++) {
                      const t4 = e3[s4] - 48;
                      if (t4 < 0 || t4 > 9) break;
                      r4 = 10 * r4 + t4;
                    }
                    this._params.params[0] = r4;
                  }
                  let o2 = false;
                  for (; s4 < t3; s4++) if (a3 = e3[s4], a3 >= 48 && a3 <= 57) this._params.addDigit(a3 - 48);
                  else if (59 === a3) this._params.addParam(0);
                  else {
                    if (58 !== a3) {
                      if (a3 >= 64 && a3 <= 126) {
                        const e4 = this._csiHandlers[this._collect << 8 | a3];
                        let t4 = e4 ? e4.length - 1 : -1;
                        for (; t4 >= 0 && (n3 = e4[t4](this._params), true !== n3); t4--) if (n3 instanceof Promise) return r3 = 1792, this._preserveStack(3, e4, t4, r3, s4), n3;
                        t4 < 0 && this._csiHandlerFb(this._collect << 8 | a3, this._params), this.precedingJoinState = 0, i4 = s4, this.currentState = 0, o2 = true;
                        break;
                      }
                      break;
                    }
                    this._params.addSubParam(-1);
                  }
                  o2 || (i4 = s4 - 1, this.currentState = 4);
                  continue;
                }
                switch (r3 = this._transitions.table[this.currentState << 8 | (s3 < l ? s3 : l)], r3 >> 8) {
                  case 2:
                    let a3 = i4;
                    const o2 = t3 - 4;
                    for (; a3 < o2 && e3[++a3] >= 32 && (e3[a3] <= 126 || e3[a3] >= l) && e3[++a3] >= 32 && (e3[a3] <= 126 || e3[a3] >= l) && e3[++a3] >= 32 && (e3[a3] <= 126 || e3[a3] >= l) && e3[++a3] >= 32 && (e3[a3] <= 126 || e3[a3] >= l); ) ;
                    if (a3 >= o2) for (; a3 < t3 && e3[a3] >= 32 && (e3[a3] <= 126 || e3[a3] >= l); ) a3++;
                    this._printHandler(e3, i4, a3), i4 = a3 - 1;
                    break;
                  case 3:
                    this._executeHandlers[s3] ? this._executeHandlers[s3]() : this._executeHandlerFb(s3), this.precedingJoinState = 0;
                    break;
                  case 0:
                    break;
                  case 1:
                    if (this._errorHandler({ position: i4, code: s3, currentState: this.currentState, collect: this._collect, params: this._params, abort: false }).abort) return;
                    break;
                  case 7:
                    const h2 = this._csiHandlers[this._collect << 8 | s3];
                    let c3 = h2 ? h2.length - 1 : -1;
                    for (; c3 >= 0 && (n3 = h2[c3](this._params), true !== n3); c3--) if (n3 instanceof Promise) return this._preserveStack(3, h2, c3, r3, i4), n3;
                    c3 < 0 && this._csiHandlerFb(this._collect << 8 | s3, this._params), this.precedingJoinState = 0;
                    break;
                  case 8:
                    do {
                      switch (s3) {
                        case 59:
                          this._params.addParam(0);
                          break;
                        case 58:
                          this._params.addSubParam(-1);
                          break;
                        default:
                          this._params.addDigit(s3 - 48);
                      }
                    } while (++i4 < t3 && (s3 = e3[i4]) > 47 && s3 < 60);
                    i4--;
                    break;
                  case 9:
                    this._collect <<= 8, this._collect |= s3;
                    break;
                  case 10:
                    const _2 = this._escHandlers[this._collect << 8 | s3];
                    let d = _2 ? _2.length - 1 : -1;
                    for (; d >= 0 && (n3 = _2[d](), true !== n3); d--) if (n3 instanceof Promise) return this._preserveStack(4, _2, d, r3, i4), n3;
                    d < 0 && this._escHandlerFb(this._collect << 8 | s3), this.precedingJoinState = 0;
                    break;
                  case 11:
                    this._params.resetZdm(), this._collect = 0;
                    break;
                  case 12:
                    this._dcsParser.hook(this._collect << 8 | s3, this._params);
                    break;
                  case 13:
                    for (let r4 = i4 + 1; ; ++r4) if (r4 >= t3 || 24 === (s3 = e3[r4]) || 26 === s3 || 27 === s3 || s3 > 127 && s3 < l) {
                      this._dcsParser.put(e3, i4, r4), i4 = r4 - 1;
                      break;
                    }
                    break;
                  case 14:
                    if (n3 = this._dcsParser.unhook(24 !== s3 && 26 !== s3), n3) return this._preserveStack(6, [], 0, r3, i4), n3;
                    27 === s3 && (r3 |= 1), this._params.resetZdm(), this._collect = 0, this.precedingJoinState = 0;
                    break;
                  case 4:
                    this._oscParser.start();
                    break;
                  case 5:
                    for (let r4 = i4 + 1; ; r4++) if (r4 >= t3 || (s3 = e3[r4]) < 32 || s3 > 127 && s3 < l) {
                      this._oscParser.put(e3, i4, r4), i4 = r4 - 1;
                      break;
                    }
                    break;
                  case 6:
                    if (n3 = this._oscParser.end(24 !== s3 && 26 !== s3), n3) return this._preserveStack(5, [], 0, r3, i4), n3;
                    27 === s3 && (r3 |= 1), this._params.resetZdm(), this._collect = 0, this.precedingJoinState = 0;
                    break;
                  case 15:
                    this._apcParser.start(this._collect << 8 | s3);
                    break;
                  case 16:
                    for (let s4 = i4 + 1; ; ++s4) if (!(s4 < t3 && (e3[s4] >= 32 && e3[s4] < 127 || e3[s4] >= 8 && e3[s4] < 14 || e3[s4] >= l))) {
                      this._apcParser.put(e3, i4, s4), i4 = s4 - 1;
                      break;
                    }
                    break;
                  case 17:
                    if (n3 = this._apcParser.end(24 !== s3 && 26 !== s3), n3) return this._preserveStack(7, [], 0, r3, i4), n3;
                    27 === s3 && (r3 |= 1), this._params.resetZdm(), this._collect = 0, this.precedingJoinState = 0;
                }
                this.currentState = 255 & r3;
              }
            }
          }
        }
        t2.EscapeSequenceParser = _;
      }, 1346(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.OscHandler = t2.OscParser = void 0;
        const s2 = i2(726), r2 = i2(4220), n2 = [];
        t2.OscParser = class {
          constructor() {
            this._state = 0, this._active = n2, this._id = -1, this._handlers = /* @__PURE__ */ Object.create(null), this._handlerFb = () => {
            }, this._stack = { paused: false, loopPosition: 0, fallThrough: false };
          }
          registerHandler(e3, t3) {
            this._handlers[e3] ??= [];
            const i3 = this._handlers[e3];
            return i3.push(t3), { dispose: () => {
              const e4 = i3.indexOf(t3);
              -1 !== e4 && i3.splice(e4, 1);
            } };
          }
          clearHandler(e3) {
            this._handlers[e3] && delete this._handlers[e3];
          }
          setHandlerFallback(e3) {
            this._handlerFb = e3;
          }
          dispose() {
            this._handlers = /* @__PURE__ */ Object.create(null), this._handlerFb = () => {
            }, this._active = n2;
          }
          reset(e3 = false) {
            if (2 === this._state) for (let t3 = this._stack.paused ? this._stack.loopPosition - 1 : this._active.length - 1; t3 >= 0; --t3) try {
              this._active[t3].end(false);
            } catch (t4) {
              if (!e3) throw t4;
            }
            this._stack.paused = false, this._active = n2, this._id = -1, this._state = 0;
          }
          _start() {
            if (this._active = this._handlers[this._id] || n2, this._active.length) for (let e3 = this._active.length - 1; e3 >= 0; e3--) this._active[e3].start();
            else this._handlerFb(this._id, "START");
          }
          _put(e3, t3, i3) {
            if (this._active.length) for (let s3 = this._active.length - 1; s3 >= 0; s3--) this._active[s3].put(e3, t3, i3);
            else this._handlerFb(this._id, "PUT", (0, s2.utf32ToString)(e3, t3, i3));
          }
          start() {
            this.reset(), this._state = 1;
          }
          put(e3, t3, i3) {
            if (3 !== this._state) {
              if (1 === this._state) for (; t3 < i3; ) {
                const i4 = e3[t3++];
                if (59 === i4) {
                  this._state = 2, this._start();
                  break;
                }
                if (i4 < 48 || 57 < i4) return void (this._state = 3);
                -1 === this._id && (this._id = 0), this._id = 10 * this._id + i4 - 48;
              }
              2 === this._state && i3 - t3 > 0 && this._put(e3, t3, i3);
            }
          }
          end(e3, t3 = true) {
            if (0 !== this._state) {
              if (3 !== this._state) if (1 === this._state && this._start(), this._active.length) {
                let i3 = false, s3 = this._active.length - 1, r3 = false;
                if (this._stack.paused && (s3 = this._stack.loopPosition - 1, i3 = t3, r3 = this._stack.fallThrough, this._stack.paused = false), !r3 && false === i3) {
                  for (; s3 >= 0 && (i3 = this._active[s3].end(e3), true !== i3); s3--) if (i3 instanceof Promise) return this._stack.paused = true, this._stack.loopPosition = s3, this._stack.fallThrough = false, i3;
                  s3--;
                }
                for (; s3 >= 0; s3--) if (i3 = this._active[s3].end(false), i3 instanceof Promise) return this._stack.paused = true, this._stack.loopPosition = s3, this._stack.fallThrough = true, i3;
              } else this._handlerFb(this._id, "END", e3);
              this._active = n2, this._id = -1, this._state = 0;
            }
          }
        };
        class a {
          constructor(e3) {
            this._handler = e3, this._data = new r2.LimitedStringBuilder(a._payloadLimit), this._hitLimit = false;
          }
          start() {
            this._data.reset(), this._hitLimit = false;
          }
          put(e3, t3, i3) {
            this._hitLimit || this._data.append((0, s2.utf32ToString)(e3, t3, i3)) && (this._hitLimit = true);
          }
          end(e3) {
            let t3 = false;
            if (this._hitLimit) t3 = false;
            else if (e3 && (t3 = this._handler(this._data.toString()), t3 instanceof Promise)) return t3.then((e4) => (this._data.reset(), this._hitLimit = false, e4));
            return this._data.reset(), this._hitLimit = false, t3;
          }
        }
        t2.OscHandler = a, a._payloadLimit = 1e7;
      }, 7262(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.Params = void 0;
        class i2 {
          static fromArray(e3) {
            const t3 = new i2();
            if (!e3.length) return t3;
            for (let i3 = Array.isArray(e3[0]) ? 1 : 0; i3 < e3.length; ++i3) {
              const s2 = e3[i3];
              if (Array.isArray(s2)) for (let e4 = 0; e4 < s2.length; ++e4) t3.addSubParam(s2[e4]);
              else t3.addParam(s2);
            }
            return t3;
          }
          constructor(e3 = 32, t3 = 32) {
            if (this.maxLength = e3, this.maxSubParamsLength = t3, t3 > 256) throw new Error("maxSubParamsLength must not be greater than 256");
            this.params = new Int32Array(e3), this.length = 0, this._subParams = new Int32Array(t3), this._subParamsLength = 0, this._subParamsIdx = new Uint16Array(e3), this._rejectDigits = false, this._rejectSubDigits = false, this._digitIsSub = false;
          }
          clone() {
            const e3 = new i2(this.maxLength, this.maxSubParamsLength);
            return e3.params.set(this.params), e3.length = this.length, e3._subParams.set(this._subParams), e3._subParamsLength = this._subParamsLength, e3._subParamsIdx.set(this._subParamsIdx), e3._rejectDigits = this._rejectDigits, e3._rejectSubDigits = this._rejectSubDigits, e3._digitIsSub = this._digitIsSub, e3;
          }
          toArray() {
            const e3 = [];
            for (let t3 = 0; t3 < this.length; ++t3) {
              e3.push(this.params[t3]);
              const i3 = this._subParamsIdx[t3] >> 8, s2 = 255 & this._subParamsIdx[t3];
              s2 - i3 > 0 && e3.push(Array.prototype.slice.call(this._subParams, i3, s2));
            }
            return e3;
          }
          reset() {
            this.length = 0, this._subParamsLength = 0, this._rejectDigits = false, this._rejectSubDigits = false, this._digitIsSub = false;
          }
          resetZdm() {
            this.length = 1, this._subParamsLength = 0, this._rejectDigits = false, this._rejectSubDigits = false, this._digitIsSub = false, this._subParamsIdx[0] = 0, this.params[0] = 0;
          }
          addParam(e3) {
            if (this._digitIsSub = false, this.length >= this.maxLength) this._rejectDigits = true;
            else {
              if (e3 < -1) throw new Error("values less than -1 are not allowed");
              this._subParamsIdx[this.length] = this._subParamsLength << 8 | this._subParamsLength, this.params[this.length++] = e3 > 2147483647 ? 2147483647 : e3;
            }
          }
          addSubParam(e3) {
            if (this._digitIsSub = true, this.length) if (this._rejectDigits || this._subParamsLength >= this.maxSubParamsLength) this._rejectSubDigits = true;
            else {
              if (e3 < -1) throw new Error("values less than -1 are not allowed");
              this._subParams[this._subParamsLength++] = e3 > 2147483647 ? 2147483647 : e3, this._subParamsIdx[this.length - 1]++;
            }
          }
          hasSubParams(e3) {
            return (255 & this._subParamsIdx[e3]) - (this._subParamsIdx[e3] >> 8) > 0;
          }
          getSubParams(e3) {
            const t3 = this._subParamsIdx[e3] >> 8, i3 = 255 & this._subParamsIdx[e3];
            return i3 - t3 > 0 ? this._subParams.subarray(t3, i3) : null;
          }
          getSubParamsAll() {
            const e3 = {};
            for (let t3 = 0; t3 < this.length; ++t3) {
              const i3 = this._subParamsIdx[t3] >> 8, s2 = 255 & this._subParamsIdx[t3];
              s2 - i3 > 0 && (e3[t3] = this._subParams.slice(i3, s2));
            }
            return e3;
          }
          addDigit(e3) {
            let t3;
            if (this._rejectDigits || !(t3 = this._digitIsSub ? this._subParamsLength : this.length) || this._digitIsSub && this._rejectSubDigits) return;
            const i3 = this._digitIsSub ? this._subParams : this.params, s2 = i3[t3 - 1];
            i3[t3 - 1] = ~s2 ? Math.min(10 * s2 + e3, 2147483647) : e3;
          }
        }
        t2.Params = i2;
      }, 3027(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.AddonManager = void 0, t2.AddonManager = class {
          constructor() {
            this._addons = [];
          }
          dispose() {
            for (let e3 = this._addons.length - 1; e3 >= 0; e3--) this._addons[e3].instance.dispose();
          }
          loadAddon(e3, t3) {
            const i2 = { instance: t3, dispose: t3.dispose, isDisposed: false };
            this._addons.push(i2), t3.dispose = () => this._wrappedAddonDispose(i2), t3.activate(e3);
          }
          _wrappedAddonDispose(e3) {
            if (e3.isDisposed) return;
            let t3 = -1;
            for (let i2 = 0; i2 < this._addons.length; i2++) if (this._addons[i2] === e3) {
              t3 = i2;
              break;
            }
            if (-1 === t3) throw new Error("Could not dispose an addon that has not been loaded");
            e3.isDisposed = true, e3.dispose.apply(e3.instance), this._addons.splice(t3, 1);
          }
        };
      }, 3235(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.BufferApiView = void 0;
        const s2 = i2(3055);
        t2.BufferApiView = class {
          constructor(e3, t3) {
            this._buffer = e3, this.type = t3;
          }
          init(e3) {
            return this._buffer = e3, this;
          }
          get cursorY() {
            return this._buffer.y;
          }
          get cursorX() {
            return this._buffer.x;
          }
          get viewportY() {
            return this._buffer.ydisp;
          }
          get baseY() {
            return this._buffer.ybase;
          }
          get length() {
            return this._buffer.lines.length;
          }
          getLine(e3) {
            const t3 = this._buffer.lines.get(e3);
            return t3 && t3;
          }
          getNullCell() {
            return new s2.CellData();
          }
        };
      }, 5101(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.BufferNamespaceApi = void 0;
        const s2 = i2(3235), r2 = i2(4812), n2 = i2(8636);
        class a extends r2.Disposable {
          constructor(e3) {
            super(), this._core = e3, this._onBufferChange = this._register(new n2.Emitter()), this.onBufferChange = this._onBufferChange.event, this._normal = new s2.BufferApiView(this._core.buffers.normal, "normal"), this._alternate = new s2.BufferApiView(this._core.buffers.alt, "alternate"), this._register(this._core.buffers.onBufferActivate(() => this._onBufferChange.fire(this.active)));
          }
          get active() {
            if (this._core.buffers.active === this._core.buffers.normal) return this.normal;
            if (this._core.buffers.active === this._core.buffers.alt) return this.alternate;
            throw new Error("Active buffer is neither normal nor alternate");
          }
          get normal() {
            return this._normal.init(this._core.buffers.normal);
          }
          get alternate() {
            return this._alternate.init(this._core.buffers.alt);
          }
        }
        t2.BufferNamespaceApi = a;
      }, 6097(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.ParserApi = void 0, t2.ParserApi = class {
          constructor(e3) {
            this._core = e3;
          }
          registerCsiHandler(e3, t3) {
            return this._core.registerCsiHandler(e3, (e4) => t3(e4.toArray()));
          }
          addCsiHandler(e3, t3) {
            return this.registerCsiHandler(e3, t3);
          }
          registerDcsHandler(e3, t3) {
            return this._core.registerDcsHandler(e3, (e4, i2) => t3(e4, i2.toArray()));
          }
          addDcsHandler(e3, t3) {
            return this.registerDcsHandler(e3, t3);
          }
          registerEscHandler(e3, t3) {
            return this._core.registerEscHandler(e3, t3);
          }
          addEscHandler(e3, t3) {
            return this.registerEscHandler(e3, t3);
          }
          registerOscHandler(e3, t3) {
            return this._core.registerOscHandler(e3, t3);
          }
          addOscHandler(e3, t3) {
            return this.registerOscHandler(e3, t3);
          }
          registerApcHandler(e3, t3) {
            return this._core.registerApcHandler(e3, t3);
          }
        };
      }, 4335(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.UnicodeApi = void 0, t2.UnicodeApi = class {
          constructor(e3) {
            this._core = e3;
          }
          register(e3) {
            this._core.unicodeService.register(e3);
          }
          get versions() {
            return this._core.unicodeService.versions;
          }
          get activeVersion() {
            return this._core.unicodeService.activeVersion;
          }
          set activeVersion(e3) {
            this._core.unicodeService.activeVersion = e3;
          }
        };
      }, 9640(e2, t2, i2) {
        var s2 = this && this.__decorate || function(e3, t3, i3, s3) {
          var r3, n3 = arguments.length, a2 = n3 < 3 ? t3 : null === s3 ? s3 = Object.getOwnPropertyDescriptor(t3, i3) : s3;
          if ("object" == typeof Reflect && "function" == typeof Reflect.decorate) a2 = Reflect.decorate(e3, t3, i3, s3);
          else for (var o2 = e3.length - 1; o2 >= 0; o2--) (r3 = e3[o2]) && (a2 = (n3 < 3 ? r3(a2) : n3 > 3 ? r3(t3, i3, a2) : r3(t3, i3)) || a2);
          return n3 > 3 && a2 && Object.defineProperty(t3, i3, a2), a2;
        }, r2 = this && this.__param || function(e3, t3) {
          return function(i3, s3) {
            t3(i3, s3, e3);
          };
        };
        Object.defineProperty(t2, "__esModule", { value: true }), t2.BufferService = void 0;
        const n2 = i2(4812), a = i2(6107), o = i2(4097), h = i2(6501), c2 = i2(8636);
        let l = class extends n2.Disposable {
          get buffer() {
            return this.buffers.active;
          }
          constructor(e3, t3) {
            super(), this.isUserScrolling = false, this._onResize = this._register(new c2.Emitter()), this.onResize = this._onResize.event, this._onScroll = this._register(new c2.Emitter()), this.onScroll = this._onScroll.event, this.cols = Math.max(e3.rawOptions.cols || 0, 2), this.rows = Math.max(e3.rawOptions.rows || 0, 1), this.buffers = this._register(new o.BufferSet(e3, this, t3)), this._register(this.buffers.onBufferActivate((e4) => {
              this._onScroll.fire(e4.activeBuffer.ydisp);
            }));
          }
          resize(e3, t3) {
            const i3 = this.cols !== e3, s3 = this.rows !== t3;
            this.cols = e3, this.rows = t3, this.buffers.resize(e3, t3), this._onResize.fire({ cols: e3, rows: t3, colsChanged: i3, rowsChanged: s3 });
          }
          reset() {
            this.buffers.reset(), this.isUserScrolling = false;
          }
          scroll(e3, t3 = false) {
            const i3 = this.buffer;
            let s3;
            s3 = this._cachedBlankLine, s3 && s3.length === this.cols && s3.getFg(0) === e3.fg && s3.getBg(0) === e3.bg ? s3._isWrapped = t3 : (s3 = i3.getBlankLine(e3, t3), this._cachedBlankLine = s3);
            const r3 = i3.ybase + i3.scrollTop, n3 = i3.ybase + i3.scrollBottom;
            if (0 === i3.scrollTop) {
              const e4 = i3.lines.isFull, t4 = n3 === i3.lines.length - 1;
              if (t4) {
                const t5 = e4 ? i3.lines.recycle() : new a.BufferLine(0), n4 = e4 ? r3 - 1 : r3;
                t5.resetForScroll(s3, n4 >= 0 ? i3.lines.get(n4) : void 0), e4 || i3.lines.push(t5);
              } else i3.lines.splice(n3 + 1, 0, s3.clone(true));
              e4 ? this.isUserScrolling && (i3.ydisp = Math.max(i3.ydisp - 1, 0)) : (i3.ybase++, this.isUserScrolling || i3.ydisp++), !t4 && i3.ybase > 0 && i3.lines.get(i3.ybase - 1)?.compact();
            } else {
              const e4 = n3 - r3 + 1;
              i3.lines.shiftElements(r3 + 1, e4 - 1, -1), i3.lines.set(n3, s3.clone(true));
            }
            this.isUserScrolling || (i3.ydisp = i3.ybase), this._onScroll.fire(i3.ydisp);
          }
          scrollLines(e3, t3) {
            if (!Number.isFinite(e3)) return;
            const i3 = this.buffer;
            if (e3 < 0) {
              if (0 === i3.ydisp) return;
              this.isUserScrolling = true;
            } else e3 + i3.ydisp >= i3.ybase && (this.isUserScrolling = false);
            const s3 = i3.ydisp;
            i3.ydisp = Math.max(Math.min(i3.ydisp + e3, i3.ybase), 0), s3 !== i3.ydisp && (t3 || this._onScroll.fire(i3.ydisp));
          }
        };
        t2.BufferService = l, t2.BufferService = l = s2([r2(0, h.IOptionsService), r2(1, h.ILogService)], l);
      }, 5746(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.CharsetService = void 0, t2.CharsetService = class {
          constructor() {
            this.glevel = 0, this._charsets = [];
          }
          get charsets() {
            return this._charsets;
          }
          reset() {
            this.charset = void 0, this._charsets = [], this.glevel = 0;
          }
          setgLevel(e3) {
            this.glevel = e3, this.charset = this._charsets[e3];
          }
          setgCharset(e3, t3) {
            this._charsets[e3] = t3, this.glevel === e3 && (this.charset = t3);
          }
        };
      }, 4071(e2, t2, i2) {
        var s2 = this && this.__decorate || function(e3, t3, i3, s3) {
          var r3, n3 = arguments.length, a2 = n3 < 3 ? t3 : null === s3 ? s3 = Object.getOwnPropertyDescriptor(t3, i3) : s3;
          if ("object" == typeof Reflect && "function" == typeof Reflect.decorate) a2 = Reflect.decorate(e3, t3, i3, s3);
          else for (var o2 = e3.length - 1; o2 >= 0; o2--) (r3 = e3[o2]) && (a2 = (n3 < 3 ? r3(a2) : n3 > 3 ? r3(t3, i3, a2) : r3(t3, i3)) || a2);
          return n3 > 3 && a2 && Object.defineProperty(t3, i3, a2), a2;
        }, r2 = this && this.__param || function(e3, t3) {
          return function(i3, s3) {
            t3(i3, s3, e3);
          };
        };
        Object.defineProperty(t2, "__esModule", { value: true }), t2.CoreService = void 0;
        const n2 = i2(4812), a = i2(6501), o = i2(8636), h = Object.freeze({ insertMode: false }), c2 = Object.freeze({ applicationCursorKeys: false, applicationKeypad: false, bracketedPasteMode: false, colorSchemeUpdates: false, cursorBlink: void 0, cursorStyle: void 0, origin: false, reverseWraparound: false, sendFocus: false, synchronizedOutput: false, win32InputMode: false, wraparound: true });
        let l = class extends n2.Disposable {
          constructor(e3, t3, i3) {
            super(), this._bufferService = e3, this._logService = t3, this._optionsService = i3, this.isCursorHidden = false, this._onData = this._register(new o.Emitter()), this.onData = this._onData.event, this._onUserInput = this._register(new o.Emitter()), this.onUserInput = this._onUserInput.event, this._onBinary = this._register(new o.Emitter()), this.onBinary = this._onBinary.event, this._onRequestScrollToBottom = this._register(new o.Emitter()), this.onRequestScrollToBottom = this._onRequestScrollToBottom.event, this.isCursorInitialized = i3.rawOptions.showCursorImmediately ?? false, this.modes = structuredClone(h), this.decPrivateModes = structuredClone(c2), this.kittyKeyboard = { flags: 0, mainFlags: 0, altFlags: 0, mainStack: [], altStack: [] };
          }
          reset() {
            this.modes = structuredClone(h), this.decPrivateModes = structuredClone(c2), this.kittyKeyboard = { flags: 0, mainFlags: 0, altFlags: 0, mainStack: [], altStack: [] };
          }
          triggerDataEvent(e3, t3 = false, i3 = false) {
            if (this._optionsService.rawOptions.disableStdin) return;
            const s3 = this._bufferService.buffer;
            t3 && this._optionsService.rawOptions.scrollOnUserInput && s3.ybase !== s3.ydisp && this._onRequestScrollToBottom.fire(), t3 && this._onUserInput.fire(i3), this._logService.debug(`sending data "${e3}"`), this._logService.trace("sending data (codes)", () => e3.split("").map((e4) => e4.charCodeAt(0))), this._onData.fire(e3);
          }
          triggerBinaryEvent(e3) {
            this._optionsService.rawOptions.disableStdin || (this._logService.debug(`sending binary "${e3}"`), this._logService.trace("sending binary (codes)", () => e3.split("").map((e4) => e4.charCodeAt(0))), this._onBinary.fire(e3));
          }
        };
        t2.CoreService = l, t2.CoreService = l = s2([r2(0, a.IBufferService), r2(1, a.ILogService), r2(2, a.IOptionsService)], l);
      }, 6025(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.InstantiationService = t2.ServiceCollection = void 0;
        const s2 = i2(6501), r2 = i2(6201);
        class n2 {
          constructor(...e3) {
            this._entries = /* @__PURE__ */ new Map();
            for (const [t3, i3] of e3) this.set(t3, i3);
          }
          set(e3, t3) {
            const i3 = this._entries.get(e3);
            return this._entries.set(e3, t3), i3;
          }
          forEach(e3) {
            for (const [t3, i3] of this._entries.entries()) e3(t3, i3);
          }
          has(e3) {
            return this._entries.has(e3);
          }
          get(e3) {
            return this._entries.get(e3);
          }
        }
        t2.ServiceCollection = n2, t2.InstantiationService = class {
          constructor() {
            this._services = new n2(), this._services.set(s2.IInstantiationService, this);
          }
          setService(e3, t3) {
            this._services.set(e3, t3);
          }
          getService(e3) {
            return this._services.get(e3);
          }
          createInstance(e3, ...t3) {
            const i3 = (0, r2.getServiceDependencies)(e3).sort((e4, t4) => e4.index - t4.index), s3 = [];
            for (const t4 of i3) {
              const i4 = this._services.get(t4.id);
              if (!i4) throw new Error(`[createInstance] ${e3.name} depends on UNKNOWN service ${t4.id._id}.`);
              s3.push(i4);
            }
            const n3 = i3.length > 0 ? i3[0].index : t3.length;
            if (t3.length !== n3) throw new Error(`[createInstance] First service dependency of ${e3.name} at position ${n3 + 1} conflicts with ${t3.length} static arguments`);
            return new e3(...[...t3, ...s3]);
          }
        };
      }, 7276(e2, t2, i2) {
        var s2 = this && this.__decorate || function(e3, t3, i3, s3) {
          var r3, n3 = arguments.length, a2 = n3 < 3 ? t3 : null === s3 ? s3 = Object.getOwnPropertyDescriptor(t3, i3) : s3;
          if ("object" == typeof Reflect && "function" == typeof Reflect.decorate) a2 = Reflect.decorate(e3, t3, i3, s3);
          else for (var o2 = e3.length - 1; o2 >= 0; o2--) (r3 = e3[o2]) && (a2 = (n3 < 3 ? r3(a2) : n3 > 3 ? r3(t3, i3, a2) : r3(t3, i3)) || a2);
          return n3 > 3 && a2 && Object.defineProperty(t3, i3, a2), a2;
        }, r2 = this && this.__param || function(e3, t3) {
          return function(i3, s3) {
            t3(i3, s3, e3);
          };
        };
        Object.defineProperty(t2, "__esModule", { value: true }), t2.LogService = void 0;
        const n2 = i2(4812), a = i2(6501), o = { trace: a.LogLevelEnum.TRACE, debug: a.LogLevelEnum.DEBUG, info: a.LogLevelEnum.INFO, warn: a.LogLevelEnum.WARN, error: a.LogLevelEnum.ERROR, off: a.LogLevelEnum.OFF };
        let h = class extends n2.Disposable {
          get logLevel() {
            return this._logLevel;
          }
          constructor(e3) {
            super(), this._optionsService = e3, this._logLevel = a.LogLevelEnum.OFF, this._updateLogLevel(), this._register(this._optionsService.onSpecificOptionChange("logLevel", () => this._updateLogLevel()));
          }
          _updateLogLevel() {
            this._logLevel = o[this._optionsService.rawOptions.logLevel];
          }
          _evalLazyOptionalParams(e3) {
            for (let t3 = 0; t3 < e3.length; t3++) "function" == typeof e3[t3] && (e3[t3] = e3[t3]());
          }
          _log(e3, t3, i3) {
            this._evalLazyOptionalParams(i3), e3.call(console, (this._optionsService.options.logger ? "" : "xterm.js: ") + t3, ...i3);
          }
          trace(e3, ...t3) {
            this._logLevel <= a.LogLevelEnum.TRACE && this._log(this._optionsService.options.logger?.trace.bind(this._optionsService.options.logger) ?? console.log, e3, t3);
          }
          debug(e3, ...t3) {
            this._logLevel <= a.LogLevelEnum.DEBUG && this._log(this._optionsService.options.logger?.debug.bind(this._optionsService.options.logger) ?? console.log, e3, t3);
          }
          info(e3, ...t3) {
            this._logLevel <= a.LogLevelEnum.INFO && this._log(this._optionsService.options.logger?.info.bind(this._optionsService.options.logger) ?? console.info, e3, t3);
          }
          warn(e3, ...t3) {
            this._logLevel <= a.LogLevelEnum.WARN && this._log(this._optionsService.options.logger?.warn.bind(this._optionsService.options.logger) ?? console.warn, e3, t3);
          }
          error(e3, ...t3) {
            this._logLevel <= a.LogLevelEnum.ERROR && this._log(this._optionsService.options.logger?.error.bind(this._optionsService.options.logger) ?? console.error, e3, t3);
          }
        };
        t2.LogService = h, t2.LogService = h = s2([r2(0, a.IOptionsService)], h);
      }, 6478(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.MouseStateService = void 0;
        const s2 = i2(4812), r2 = i2(8636), n2 = { NONE: { events: 0, restrict: () => false }, X10: { events: 1, restrict: (e3) => 4 !== e3.button && 1 === e3.action && (e3.ctrl = false, e3.alt = false, e3.shift = false, true) }, VT200: { events: 19, restrict: (e3) => 32 !== e3.action }, DRAG: { events: 23, restrict: (e3) => 32 !== e3.action || 3 !== e3.button }, ANY: { events: 31, restrict: (e3) => true } };
        function a(e3, t3) {
          let i3 = (e3.ctrl ? 16 : 0) | (e3.shift ? 4 : 0) | (e3.alt ? 8 : 0);
          return 4 === e3.button ? (i3 |= 64, i3 |= e3.action) : (i3 |= 3 & e3.button, 4 & e3.button && (i3 |= 64), 8 & e3.button && (i3 |= 128), 32 === e3.action ? i3 |= 32 : 0 !== e3.action || t3 || (i3 |= 3)), i3;
        }
        const o = String.fromCharCode, h = { DEFAULT: (e3) => {
          const t3 = [a(e3, false) + 32, e3.col + 32, e3.row + 32];
          return t3[0] > 255 || t3[1] > 255 || t3[2] > 255 ? "" : `\x1B[M${o(t3[0])}${o(t3[1])}${o(t3[2])}`;
        }, SGR: (e3) => {
          const t3 = 0 === e3.action && 4 !== e3.button ? "m" : "M";
          return `\x1B[<${a(e3, true)};${e3.col};${e3.row}${t3}`;
        }, SGR_PIXELS: (e3) => {
          const t3 = 0 === e3.action && 4 !== e3.button ? "m" : "M";
          return `\x1B[<${a(e3, true)};${e3.x};${e3.y}${t3}`;
        } };
        class c2 extends s2.Disposable {
          constructor() {
            super(), this._protocols = {}, this._encodings = {}, this._activeProtocol = "", this._activeEncoding = "", this._onProtocolChange = this._register(new r2.Emitter()), this.onProtocolChange = this._onProtocolChange.event;
            for (const e3 of Object.keys(n2)) this.addProtocol(e3, n2[e3]);
            for (const e3 of Object.keys(h)) this.addEncoding(e3, h[e3]);
            this.reset();
          }
          addProtocol(e3, t3) {
            this._protocols[e3] = t3;
          }
          addEncoding(e3, t3) {
            this._encodings[e3] = t3;
          }
          get activeProtocol() {
            return this._activeProtocol;
          }
          get areMouseEventsActive() {
            return 0 !== this._protocols[this._activeProtocol].events;
          }
          set activeProtocol(e3) {
            if (!this._protocols[e3]) throw new Error(`unknown protocol "${e3}"`);
            this._activeProtocol = e3, this._onProtocolChange.fire(this._protocols[e3].events);
          }
          get activeEncoding() {
            return this._activeEncoding;
          }
          set activeEncoding(e3) {
            if (!this._encodings[e3]) throw new Error(`unknown encoding "${e3}"`);
            this._activeEncoding = e3;
          }
          reset() {
            this.activeProtocol = "NONE", this.activeEncoding = "DEFAULT";
          }
          setCustomWheelEventHandler(e3) {
            this._customWheelEventHandler = e3;
          }
          allowCustomWheelEvent(e3) {
            return !this._customWheelEventHandler || false !== this._customWheelEventHandler(e3);
          }
          restrictMouseEvent(e3) {
            return this._protocols[this._activeProtocol].restrict(e3);
          }
          encodeMouseEvent(e3) {
            return this._encodings[this._activeEncoding](e3);
          }
          get isDefaultEncoding() {
            return "DEFAULT" === this._activeEncoding;
          }
          get isPixelEncoding() {
            return "SGR_PIXELS" === this._activeEncoding;
          }
        }
        t2.MouseStateService = c2;
      }, 56(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.OptionsService = t2.DEFAULT_OPTIONS = void 0;
        const s2 = i2(4812), r2 = i2(701), n2 = i2(8636);
        t2.DEFAULT_OPTIONS = { cols: 80, rows: 24, showCursorImmediately: false, cursorBlink: false, blinkIntervalDuration: 0, cursorStyle: "block", cursorWidth: 1, cursorInactiveStyle: "outline", drawBoldTextInBrightColors: true, documentOverride: null, fastScrollSensitivity: 5, fontFamily: "monospace", fontSize: 15, fontWeight: "normal", fontWeightBold: "bold", ignoreBracketedPasteMode: false, lineHeight: 1, letterSpacing: 0, linkHandler: null, logLevel: "info", logger: null, scrollback: 1e3, scrollbar: { showScrollbar: true }, scrollOnEraseInDisplay: false, scrollOnUserInput: true, scrollSensitivity: 1, screenReaderMode: false, smoothScrollDuration: 0, macOptionIsMeta: false, macOptionClickForcesSelection: false, minimumContrastRatio: 1, mouseEventsRequireAlt: false, disableStdin: false, allowProposedApi: false, allowTransparency: false, tabStopWidth: 8, theme: {}, reflowCursorLine: false, rescaleOverlappingGlyphs: false, rightClickSelectsWord: r2.isMac, windowOptions: {}, windowsPty: {}, wordSeparator: " ()[]{}',\"`", altClickMovesCursor: true, convertEol: false, termName: "xterm", quirks: {}, vtExtensions: {} };
        const a = ["normal", "bold", "100", "200", "300", "400", "500", "600", "700", "800", "900"];
        class o extends s2.Disposable {
          constructor(e3) {
            super(), this._onOptionChange = this._register(new n2.Emitter()), this.onOptionChange = this._onOptionChange.event;
            const i3 = { ...t2.DEFAULT_OPTIONS };
            for (const t3 in e3) if (t3 in i3) try {
              const s3 = e3[t3];
              i3[t3] = this._sanitizeAndValidateOption(t3, s3);
            } catch (e4) {
              console.error(e4);
            }
            this.rawOptions = i3, this.options = { ...i3 }, this._setupOptions(), this._register((0, s2.toDisposable)(() => {
              this.rawOptions.linkHandler = null, this.rawOptions.documentOverride = null;
            }));
          }
          onSpecificOptionChange(e3, t3) {
            return this.onOptionChange((i3) => {
              i3 === e3 && t3(this.rawOptions[e3]);
            });
          }
          onMultipleOptionChange(e3, t3) {
            return this.onOptionChange((i3) => {
              -1 !== e3.indexOf(i3) && t3();
            });
          }
          _setupOptions() {
            const e3 = (e4) => {
              if (!(e4 in t2.DEFAULT_OPTIONS)) throw new Error(`No option with key "${e4}"`);
              return this.rawOptions[e4];
            }, i3 = (e4, i4) => {
              if (!(e4 in t2.DEFAULT_OPTIONS)) throw new Error(`No option with key "${e4}"`);
              i4 = this._sanitizeAndValidateOption(e4, i4), this.rawOptions[e4] !== i4 && (this.rawOptions[e4] = i4, this._onOptionChange.fire(e4));
            };
            for (const t3 in this.rawOptions) {
              const s3 = { get: e3.bind(this, t3), set: i3.bind(this, t3) };
              Object.defineProperty(this.options, t3, s3);
            }
          }
          _sanitizeAndValidateOption(e3, i3) {
            switch (e3) {
              case "cursorStyle":
                if (i3 || (i3 = t2.DEFAULT_OPTIONS[e3]), !/* @__PURE__ */ (function(e4) {
                  return "block" === e4 || "underline" === e4 || "bar" === e4;
                })(i3)) throw new Error(`"${i3}" is not a valid value for ${e3}`);
                break;
              case "wordSeparator":
                i3 || (i3 = t2.DEFAULT_OPTIONS[e3]);
                break;
              case "fontWeight":
              case "fontWeightBold":
                if ("number" == typeof i3 && 1 <= i3 && i3 <= 1e3) break;
                i3 = a.includes(i3) ? i3 : t2.DEFAULT_OPTIONS[e3];
                break;
              case "blinkIntervalDuration":
                if ((i3 = Math.floor(i3)) < 0) throw new Error(`${e3} cannot be less than 0, value: ${i3}`);
                break;
              case "cursorWidth":
                i3 = Math.floor(i3);
              case "lineHeight":
              case "tabStopWidth":
                if (i3 < 1) throw new Error(`${e3} cannot be less than 1, value: ${i3}`);
                break;
              case "minimumContrastRatio":
                i3 = Math.max(1, Math.min(21, Math.round(10 * i3) / 10));
                break;
              case "scrollback":
                if ((i3 = Math.min(i3, 4294967295)) < 0) throw new Error(`${e3} cannot be less than 0, value: ${i3}`);
                break;
              case "fastScrollSensitivity":
              case "scrollSensitivity":
                if (i3 <= 0) throw new Error(`${e3} cannot be less than or equal to 0, value: ${i3}`);
                break;
              case "rows":
              case "cols":
                if (!i3 && 0 !== i3) throw new Error(`${e3} must be numeric, value: ${i3}`);
                break;
              case "windowsPty":
                i3 = i3 ?? {};
            }
            return i3;
          }
        }
        t2.OptionsService = o;
      }, 8811(e2, t2, i2) {
        var s2 = this && this.__decorate || function(e3, t3, i3, s3) {
          var r3, n3 = arguments.length, a2 = n3 < 3 ? t3 : null === s3 ? s3 = Object.getOwnPropertyDescriptor(t3, i3) : s3;
          if ("object" == typeof Reflect && "function" == typeof Reflect.decorate) a2 = Reflect.decorate(e3, t3, i3, s3);
          else for (var o2 = e3.length - 1; o2 >= 0; o2--) (r3 = e3[o2]) && (a2 = (n3 < 3 ? r3(a2) : n3 > 3 ? r3(t3, i3, a2) : r3(t3, i3)) || a2);
          return n3 > 3 && a2 && Object.defineProperty(t3, i3, a2), a2;
        }, r2 = this && this.__param || function(e3, t3) {
          return function(i3, s3) {
            t3(i3, s3, e3);
          };
        };
        Object.defineProperty(t2, "__esModule", { value: true }), t2.OscLinkService = void 0;
        const n2 = i2(6501), a = 256;
        let o = class {
          constructor(e3) {
            this._bufferService = e3, this._nextId = 1, this._altLinks = /* @__PURE__ */ new Set(), this._nextAltSweep = a, this._entriesWithId = /* @__PURE__ */ new Map(), this._dataByLinkId = /* @__PURE__ */ new Map();
          }
          registerLink(e3) {
            const t3 = this._bufferService.buffer, i3 = void 0 === e3.id ? void 0 : `${e3.id};;${e3.uri}`;
            if (void 0 !== i3) {
              const e4 = this._entriesWithId.get(i3);
              if (e4) return this.addLineToLink(e4.id, t3.ybase + t3.y), e4.id;
            }
            const s3 = t3 === this._bufferService.buffers.alt;
            if (s3) {
              const e4 = this._altLinks.size;
              e4 >= this._nextAltSweep ? this._discardOverwrittenLinks() : this._nextAltSweep > a && 4 * e4 < this._nextAltSweep && (this._nextAltSweep = Math.max(a, 2 * e4));
            }
            const r3 = t3.addMarker(t3.ybase + t3.y, true), n3 = { data: e3, key: i3, id: this._nextId++, lines: [r3] };
            return r3.onDispose(() => this._removeMarkerFromLink(n3, r3)), void 0 !== i3 && this._entriesWithId.set(i3, n3), s3 && this._altLinks.add(n3), this._dataByLinkId.set(n3.id, n3), n3.id;
          }
          addLineToLink(e3, t3) {
            const i3 = this._dataByLinkId.get(e3);
            if (i3 && i3.lines[i3.lines.length - 1]?.line !== t3 && i3.lines.every((e4) => e4.line !== t3)) {
              const e4 = this._bufferService.buffer.addMarker(t3, true);
              i3.lines.push(e4), e4.onDispose(() => this._removeMarkerFromLink(i3, e4));
            }
          }
          getLinkData(e3) {
            return this._dataByLinkId.get(e3)?.data;
          }
          _discardOverwrittenLinks() {
            const { normal: e3, alt: t3 } = this._bufferService.buffers, i3 = /* @__PURE__ */ new Set([e3.savedCurAttrData.extended.urlId, t3.savedCurAttrData.extended.urlId]);
            for (let e4 = 0; e4 < t3.lines.length; e4++) {
              const s3 = t3.lines.get(e4);
              if (false !== s3.mayHaveExtendedAttrs?.()) for (let e5 = 0; e5 < s3.length; e5++) {
                const t4 = s3.getExtended(e5).urlId;
                t4 && i3.add(t4);
              }
            }
            this._nextAltSweep = 2 * this._altLinks.size;
            for (const e4 of Array.from(this._altLinks)) if (!i3.has(e4.id)) for (let t4 = e4.lines.length - 1; t4 >= 0; t4--) e4.lines[t4].dispose();
            this._nextAltSweep = Math.max(a, 2 * this._altLinks.size);
          }
          _removeMarkerFromLink(e3, t3) {
            const i3 = e3.lines.indexOf(t3);
            -1 !== i3 && (e3.lines.splice(i3, 1), 0 === e3.lines.length && (void 0 !== e3.key && this._entriesWithId.delete(e3.key), this._altLinks.delete(e3), this._dataByLinkId.delete(e3.id)));
          }
        };
        t2.OscLinkService = o, t2.OscLinkService = o = s2([r2(0, n2.IBufferService)], o);
      }, 6201(e2, t2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.serviceRegistry = void 0, t2.getServiceDependencies = function(e3) {
          return e3.di$dependencies || [];
        }, t2.createDecorator = function(e3) {
          if (t2.serviceRegistry.has(e3)) return t2.serviceRegistry.get(e3);
          const i2 = function(e4, t3, s2) {
            if (3 !== arguments.length) throw new Error("@IServiceName-decorator can only be used to decorate a parameter");
            !(function(e5, t4, i3) {
              t4.di$target === t4 ? t4.di$dependencies.push({ id: e5, index: i3 }) : (t4.di$dependencies = [{ id: e5, index: i3 }], t4.di$target = t4);
            })(i2, e4, s2);
          };
          return i2._id = e3, t2.serviceRegistry.set(e3, i2), i2;
        }, t2.serviceRegistry = /* @__PURE__ */ new Map();
      }, 6501(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.IDecorationService = t2.IUnicodeService = t2.IOscLinkService = t2.IOptionsService = t2.ILogService = t2.LogLevelEnum = t2.IInstantiationService = t2.ICharsetService = t2.ICoreService = t2.IMouseStateService = t2.IBufferService = void 0;
        const s2 = i2(6201);
        var r2;
        t2.IBufferService = (0, s2.createDecorator)("BufferService"), t2.IMouseStateService = (0, s2.createDecorator)("MouseStateService"), t2.ICoreService = (0, s2.createDecorator)("CoreService"), t2.ICharsetService = (0, s2.createDecorator)("CharsetService"), t2.IInstantiationService = (0, s2.createDecorator)("InstantiationService"), (function(e3) {
          e3[e3.TRACE = 0] = "TRACE", e3[e3.DEBUG = 1] = "DEBUG", e3[e3.INFO = 2] = "INFO", e3[e3.WARN = 3] = "WARN", e3[e3.ERROR = 4] = "ERROR", e3[e3.OFF = 5] = "OFF";
        })(r2 || (t2.LogLevelEnum = r2 = {})), t2.ILogService = (0, s2.createDecorator)("LogService"), t2.IOptionsService = (0, s2.createDecorator)("OptionsService"), t2.IOscLinkService = (0, s2.createDecorator)("OscLinkService"), t2.IUnicodeService = (0, s2.createDecorator)("UnicodeService"), t2.IDecorationService = (0, s2.createDecorator)("DecorationService");
      }, 6415(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.UnicodeService = void 0;
        const s2 = i2(8636);
        class r2 {
          constructor() {
            this._providers = /* @__PURE__ */ Object.create(null), this._active = "", this._onChange = new s2.Emitter(), this.onChange = this._onChange.event;
          }
          static extractShouldJoin(e3) {
            return !!(1 & e3);
          }
          static extractWidth(e3) {
            return e3 >> 1 & 3;
          }
          static extractCharKind(e3) {
            return e3 >> 3;
          }
          static createPropertyValue(e3, t3, i3 = false) {
            return (16777215 & e3) << 3 | (3 & t3) << 1 | (i3 ? 1 : 0);
          }
          dispose() {
            this._onChange.dispose();
          }
          get versions() {
            return Object.keys(this._providers);
          }
          get activeVersion() {
            return this._active;
          }
          set activeVersion(e3) {
            if (!this._providers[e3]) throw new Error(`unknown Unicode version "${e3}"`);
            this._active = e3, this._activeProvider = this._providers[e3], this._onChange.fire(e3);
          }
          register(e3) {
            this._providers[e3.version] = e3, this._active || (this.activeVersion = e3.version);
          }
          wcwidth(e3) {
            return this._activeProvider.wcwidth(e3);
          }
          getStringCellWidth(e3) {
            let t3 = 0, i3 = 0;
            const s3 = e3.length;
            for (let n2 = 0; n2 < s3; ++n2) {
              let a = e3.charCodeAt(n2);
              if (55296 <= a && a <= 56319) {
                if (++n2 >= s3) return t3 + this.wcwidth(a);
                const i4 = e3.charCodeAt(n2);
                56320 <= i4 && i4 <= 57343 ? a = 1024 * (a - 55296) + i4 - 56320 + 65536 : t3 += this.wcwidth(i4);
              }
              const o = this.charProperties(a, i3);
              let h = r2.extractWidth(o);
              r2.extractShouldJoin(o) && (h -= r2.extractWidth(i3)), t3 += h, i3 = o;
            }
            return t3;
          }
          charProperties(e3, t3) {
            return this._activeProvider.charProperties(e3, t3);
          }
        }
        t2.UnicodeService = r2;
      }, 5856(e2, t2, i2) {
        Object.defineProperty(t2, "__esModule", { value: true }), t2.Terminal = void 0;
        const s2 = i2(6107), r2 = i2(5777), n2 = i2(1347), a = i2(8636);
        class o extends r2.CoreTerminal {
          constructor(e3 = {}) {
            super(e3), this._onBell = this._register(new a.Emitter()), this.onBell = this._onBell.event, this._onCursorMove = this._register(new a.Emitter()), this.onCursorMove = this._onCursorMove.event, this._onTitleChange = this._register(new a.Emitter()), this.onTitleChange = this._onTitleChange.event, this._onA11yCharEmitter = this._register(new a.Emitter()), this.onA11yChar = this._onA11yCharEmitter.event, this._onA11yTabEmitter = this._register(new a.Emitter()), this.onA11yTab = this._onA11yTabEmitter.event, this._setup(), (0, n2.attachGroundRun)(this._inputHandler, this._bufferService, this._charsetService, this.coreService, this.optionsService, this.unicodeService), this._register(this._inputHandler.onRequestBell(() => this.bell())), this._register(this._inputHandler.onRequestReset(() => this.reset())), this._register(a.EventUtils.forward(this._inputHandler.onCursorMove, this._onCursorMove)), this._register(a.EventUtils.forward(this._inputHandler.onTitleChange, this._onTitleChange)), this._register(a.EventUtils.forward(this._inputHandler.onA11yChar, this._onA11yCharEmitter)), this._register(a.EventUtils.forward(this._inputHandler.onA11yTab, this._onA11yTabEmitter)), this._register(a.EventUtils.forward(a.EventUtils.map(this._inputHandler.onRequestRefreshRows, (e4) => ({ start: e4?.start ?? 0, end: e4?.end ?? this.rows - 1 })), this._onRender));
          }
          get buffer() {
            return this.buffers.active;
          }
          get markers() {
            return this.buffer.markers;
          }
          registerMarker(e3) {
            return this.buffer.addMarker(this.buffer.ybase + this.buffer.y + e3);
          }
          bell() {
            this._onBell.fire();
          }
          input(e3, t3 = true) {
            this.coreService.triggerDataEvent(e3, t3);
          }
          resize(e3, t3) {
            e3 === this.cols && t3 === this.rows || super.resize(e3, t3);
          }
          clear() {
            this.buffer.clearAllMarkers(), this.buffer.lines.set(0, this.buffer.lines.get(this.buffer.ybase + this.buffer.y)), this.buffer.lines.length = 1, this.buffer.ydisp = 0, this.buffer.ybase = 0, this.buffer.y = 0;
            for (let e3 = 1; e3 < this.rows; e3++) this.buffer.lines.push(this.buffer.getBlankLine(s2.DEFAULT_ATTR_DATA));
            this._onScroll.fire({ position: this.buffer.ydisp });
          }
          reset() {
            this.options.rows = this.rows, this.options.cols = this.cols, this._setup(), super.reset();
          }
        }
        t2.Terminal = o;
      } }, t = {};
      function i(s2) {
        var r2 = t[s2];
        if (void 0 !== r2) return r2.exports;
        var n2 = t[s2] = { exports: {} };
        return e[s2].call(n2.exports, n2, n2.exports, i), n2.exports;
      }
      var s = {};
      (() => {
        var e2 = s;
        Object.defineProperty(e2, "__esModule", { value: true }), e2.Terminal = void 0;
        const t2 = i(5101), r2 = i(6097), n2 = i(4335), a = i(5856), o = i(7566), h = i(3027), c2 = i(4812), l = ["cols", "rows"];
        class _ extends c2.Disposable {
          static setFastPath(e3) {
            (0, o.setFastPath)(e3);
          }
          constructor(e3) {
            super(), this._core = this._register(new a.Terminal(e3)), this._addonManager = this._register(new h.AddonManager()), this._publicOptions = { ...this._core.options };
            const t3 = (e4) => this._core.options[e4], i2 = (e4, t4) => {
              this._checkReadonlyOptions(e4), this._core.options[e4] = t4;
            };
            for (const e4 in this._core.options) {
              const s2 = { get: t3.bind(this, e4), set: i2.bind(this, e4) };
              Object.defineProperty(this._publicOptions, e4, s2);
            }
          }
          _checkReadonlyOptions(e3) {
            if (l.includes(e3)) throw new Error(`Option "${e3}" can only be set in the constructor`);
          }
          _checkProposedApi() {
            if (!this._core.optionsService.options.allowProposedApi) throw new Error("You must set the allowProposedApi option to true to use proposed API");
          }
          get onBell() {
            return this._core.onBell;
          }
          get onBinary() {
            return this._core.onBinary;
          }
          get onCursorMove() {
            return this._core.onCursorMove;
          }
          get onData() {
            return this._core.onData;
          }
          get onLineFeed() {
            return this._core.onLineFeed;
          }
          get onRender() {
            return this._core.onRender;
          }
          get onResize() {
            return this._core.onResize;
          }
          get onScroll() {
            return this._core.onScroll;
          }
          get onTitleChange() {
            return this._core.onTitleChange;
          }
          get onWriteParsed() {
            return this._core.onWriteParsed;
          }
          get parser() {
            return this._parser ??= new r2.ParserApi(this._core), this._parser;
          }
          get unicode() {
            return this._checkProposedApi(), new n2.UnicodeApi(this._core);
          }
          get rows() {
            return this._core.rows;
          }
          get cols() {
            return this._core.cols;
          }
          get buffer() {
            return this._buffer ??= this._register(new t2.BufferNamespaceApi(this._core)), this._buffer;
          }
          get markers() {
            return this._core.markers;
          }
          get modes() {
            const e3 = this._core.coreService.decPrivateModes;
            let t3 = "none";
            switch (this._core.mouseStateService.activeProtocol) {
              case "X10":
                t3 = "x10";
                break;
              case "VT200":
                t3 = "vt200";
                break;
              case "DRAG":
                t3 = "drag";
                break;
              case "ANY":
                t3 = "any";
            }
            return { applicationCursorKeysMode: e3.applicationCursorKeys, applicationKeypadMode: e3.applicationKeypad, bracketedPasteMode: e3.bracketedPasteMode, insertMode: this._core.coreService.modes.insertMode, mouseTrackingMode: t3, originMode: e3.origin, reverseWraparoundMode: e3.reverseWraparound, sendFocusMode: e3.sendFocus, showCursor: !this._core.coreService.isCursorHidden, synchronizedOutputMode: e3.synchronizedOutput, win32InputMode: e3.win32InputMode, wraparoundMode: e3.wraparound };
          }
          get options() {
            return this._publicOptions;
          }
          set options(e3) {
            for (const t3 in e3) this._publicOptions[t3] = e3[t3];
          }
          input(e3, t3 = true) {
            this._core.input(e3, t3);
          }
          resize(e3, t3) {
            this._verifyIntegers(e3, t3), this._core.resize(e3, t3);
          }
          registerMarker(e3 = 0) {
            return this._verifyIntegers(e3), this._core.registerMarker(e3);
          }
          addMarker(e3) {
            return this.registerMarker(e3);
          }
          dispose() {
            super.dispose();
          }
          scrollLines(e3) {
            this._verifyIntegers(e3), this._core.scrollLines(e3);
          }
          scrollPages(e3) {
            this._verifyIntegers(e3), this._core.scrollPages(e3);
          }
          scrollToTop() {
            this._core.scrollToTop();
          }
          scrollToBottom() {
            this._core.scrollToBottom();
          }
          scrollToLine(e3) {
            this._verifyIntegers(e3), this._core.scrollToLine(e3);
          }
          clear() {
            this._core.clear();
          }
          write(e3, t3) {
            this._core.write(e3, t3);
          }
          writeln(e3, t3) {
            this._core.writeln(e3, t3);
          }
          reset() {
            this._core.reset();
          }
          loadAddon(e3) {
            this._addonManager.loadAddon(this, e3);
          }
          _verifyIntegers(...e3) {
            for (const t3 of e3) if (t3 === 1 / 0 || isNaN(t3) || t3 % 1 != 0) throw new Error("This API only accepts integers");
          }
        }
        e2.Terminal = _;
      })();
      var r = exports2;
      for (var n in s) r[n] = s[n];
      s.__esModule && Object.defineProperty(r, "__esModule", { value: true });
    })();
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/constants.js
var require_constants = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/constants.js"(exports2, module2) {
    "use strict";
    var BINARY_TYPES = ["nodebuffer", "arraybuffer", "fragments"];
    var hasBlob = typeof Blob !== "undefined";
    if (hasBlob) BINARY_TYPES.push("blob");
    module2.exports = {
      BINARY_TYPES,
      CLOSE_TIMEOUT: 3e4,
      EMPTY_BUFFER: Buffer.alloc(0),
      GUID: "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
      hasBlob,
      kForOnEventAttribute: /* @__PURE__ */ Symbol("kIsForOnEventAttribute"),
      kListener: /* @__PURE__ */ Symbol("kListener"),
      kStatusCode: /* @__PURE__ */ Symbol("status-code"),
      kWebSocket: /* @__PURE__ */ Symbol("websocket"),
      NOOP: () => {
      }
    };
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/buffer-util.js
var require_buffer_util = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/buffer-util.js"(exports2, module2) {
    "use strict";
    var { websocketMask, websocketUnmask } = require("http");
    var {
      types: { isAnyArrayBuffer }
    } = require("util");
    var { EMPTY_BUFFER } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    function concat(list, totalLength) {
      if (list.length === 0) return EMPTY_BUFFER;
      if (list.length === 1) return list[0];
      const target = Buffer.allocUnsafe(totalLength);
      let offset = 0;
      for (let i = 0; i < list.length; i++) {
        const buf = list[i];
        target.set(buf, offset);
        offset += buf.length;
      }
      if (offset < totalLength) {
        return new FastBuffer(target.buffer, target.byteOffset, offset);
      }
      return target;
    }
    function concatSlow(list, totalLength) {
      if (list.length === 0) return EMPTY_BUFFER;
      if (list.length === 1) {
        const buf = list[0];
        if (buf.length === buf.buffer.byteLength) return buf;
        const target2 = Buffer.allocUnsafeSlow(buf.length);
        target2.set(buf);
        return target2;
      }
      const target = Buffer.allocUnsafeSlow(totalLength);
      let offset = 0;
      for (let i = 0; i < list.length; i++) {
        const buf = list[i];
        target.set(buf, offset);
        offset += buf.length;
      }
      if (offset < totalLength) {
        return new FastBuffer(target.buffer, target.byteOffset, offset);
      }
      return target;
    }
    function _mask(source, mask, output, offset, length) {
      for (let i = 0; i < length; i++) {
        output[offset + i] = source[i] ^ mask[i & 3];
      }
    }
    function _unmask(buffer, mask) {
      for (let i = 0; i < buffer.length; i++) {
        buffer[i] ^= mask[i & 3];
      }
    }
    function toArrayBuffer(buf) {
      if (buf.length === buf.buffer.byteLength) {
        return buf.buffer;
      }
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    }
    function toBuffer(data) {
      toBuffer.readOnly = true;
      if (Buffer.isBuffer(data)) return data;
      let buf;
      if (isAnyArrayBuffer(data)) {
        buf = new FastBuffer(data);
      } else if (ArrayBuffer.isView(data)) {
        buf = new FastBuffer(data.buffer, data.byteOffset, data.byteLength);
      } else {
        buf = Buffer.from(data);
        toBuffer.readOnly = false;
      }
      return buf;
    }
    module2.exports = {
      concat,
      concatSlow,
      mask: _mask,
      toArrayBuffer,
      toBuffer,
      unmask: _unmask
    };
    if (websocketMask) {
      module2.exports.mask = function(source, mask, output, offset, length) {
        if (length < 24) _mask(source, mask, output, offset, length);
        else websocketMask(source, mask, output, offset, length);
      };
      module2.exports.unmask = function(buffer, mask) {
        if (buffer.length < 24) _unmask(buffer, mask);
        else websocketUnmask(buffer, mask);
      };
    } else if (!process.env.WS_NO_BUFFER_UTIL) {
      try {
        const bufferUtil = require("bufferutil");
        module2.exports.mask = function(source, mask, output, offset, length) {
          if (length < 48) _mask(source, mask, output, offset, length);
          else bufferUtil.mask(source, mask, output, offset, length);
        };
        module2.exports.unmask = function(buffer, mask) {
          if (buffer.length < 32) _unmask(buffer, mask);
          else bufferUtil.unmask(buffer, mask);
        };
      } catch (e) {
      }
    }
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/limiter.js
var require_limiter = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/limiter.js"(exports2, module2) {
    "use strict";
    var kDone = /* @__PURE__ */ Symbol("kDone");
    var kRun = /* @__PURE__ */ Symbol("kRun");
    var Limiter = class {
      /**
       * Creates a new `Limiter`.
       *
       * @param {Number} [concurrency=Infinity] The maximum number of jobs allowed
       *     to run concurrently
       */
      constructor(concurrency) {
        this[kDone] = () => {
          this.pending--;
          this[kRun]();
        };
        this.concurrency = concurrency || Infinity;
        this.jobs = [];
        this.pending = 0;
      }
      /**
       * Adds a job to the queue.
       *
       * @param {Function} job The job to run
       * @public
       */
      add(job) {
        this.jobs.push(job);
        this[kRun]();
      }
      /**
       * Removes a job from the queue and runs it if possible.
       *
       * @private
       */
      [kRun]() {
        if (this.pending === this.concurrency) return;
        if (this.jobs.length) {
          const job = this.jobs.shift();
          this.pending++;
          job(this[kDone]);
        }
      }
    };
    module2.exports = Limiter;
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/permessage-deflate.js
var require_permessage_deflate = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/permessage-deflate.js"(exports2, module2) {
    "use strict";
    var zlib = require("zlib");
    var bufferUtil = require_buffer_util();
    var Limiter = require_limiter();
    var { kStatusCode } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    var TRAILER = Buffer.from([0, 0, 255, 255]);
    var kPerMessageDeflate = /* @__PURE__ */ Symbol("permessage-deflate");
    var kTotalLength = /* @__PURE__ */ Symbol("total-length");
    var kCallback = /* @__PURE__ */ Symbol("callback");
    var kBuffers = /* @__PURE__ */ Symbol("buffers");
    var kError = /* @__PURE__ */ Symbol("error");
    var windowBitsRegex = /^(?:[89]|1[0-5])$/;
    var zlibLimiter;
    var PerMessageDeflate2 = class {
      /**
       * Creates a PerMessageDeflate instance.
       *
       * @param {Object} [options] Configuration options
       * @param {(Boolean|Number)} [options.clientMaxWindowBits] Advertise support
       *     for, or request, a custom client window size
       * @param {Boolean} [options.clientNoContextTakeover=false] Advertise/
       *     acknowledge disabling of client context takeover
       * @param {Number} [options.concurrencyLimit=10] The number of concurrent
       *     calls to zlib
       * @param {Boolean} [options.isServer=false] Create the instance in either
       *     server or client mode
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {(Boolean|Number)} [options.serverMaxWindowBits] Request/confirm the
       *     use of a custom server window size
       * @param {Boolean} [options.serverNoContextTakeover=false] Request/accept
       *     disabling of server context takeover
       * @param {Number} [options.threshold=1024] Size (in bytes) below which
       *     messages should not be compressed if context takeover is disabled
       * @param {Object} [options.zlibDeflateOptions] Options to pass to zlib on
       *     deflate
       * @param {Object} [options.zlibInflateOptions] Options to pass to zlib on
       *     inflate
       */
      constructor(options) {
        this._options = options || {};
        this._threshold = this._options.threshold !== void 0 ? this._options.threshold : 1024;
        this._maxPayload = this._options.maxPayload | 0;
        this._isServer = !!this._options.isServer;
        this._deflate = null;
        this._inflate = null;
        this.params = null;
        if (!zlibLimiter) {
          const concurrency = this._options.concurrencyLimit !== void 0 ? this._options.concurrencyLimit : 10;
          zlibLimiter = new Limiter(concurrency);
        }
      }
      /**
       * @type {String}
       */
      static get extensionName() {
        return "permessage-deflate";
      }
      /**
       * Create an extension negotiation offer.
       *
       * @return {Object} Extension parameters
       * @public
       */
      offer() {
        const params = {};
        if (this._options.serverNoContextTakeover) {
          params.server_no_context_takeover = true;
        }
        if (this._options.clientNoContextTakeover) {
          params.client_no_context_takeover = true;
        }
        if (this._options.serverMaxWindowBits) {
          params.server_max_window_bits = this._options.serverMaxWindowBits;
        }
        if (this._options.clientMaxWindowBits) {
          params.client_max_window_bits = this._options.clientMaxWindowBits;
        } else if (this._options.clientMaxWindowBits == null) {
          params.client_max_window_bits = true;
        }
        return params;
      }
      /**
       * Accept an extension negotiation offer/response.
       *
       * @param {Array} configurations The extension negotiation offers/response
       * @return {Object} Accepted configuration
       * @public
       */
      accept(configurations) {
        configurations = this.normalizeParams(configurations);
        this.params = this._isServer ? this.acceptAsServer(configurations) : this.acceptAsClient(configurations);
        return this.params;
      }
      /**
       * Releases all resources used by the extension.
       *
       * @public
       */
      cleanup() {
        if (this._inflate) {
          this._inflate.close();
          this._inflate = null;
        }
        if (this._deflate) {
          const callback = this._deflate[kCallback];
          this._deflate.close();
          this._deflate = null;
          if (callback) {
            callback(
              new Error(
                "The deflate stream was closed while data was being processed"
              )
            );
          }
        }
      }
      /**
       *  Accept an extension negotiation offer.
       *
       * @param {Array} offers The extension negotiation offers
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsServer(offers) {
        const opts = this._options;
        const accepted = offers.find((params) => {
          if (opts.serverNoContextTakeover === false && params.server_no_context_takeover || params.server_max_window_bits && (opts.serverMaxWindowBits === false || typeof opts.serverMaxWindowBits === "number" && opts.serverMaxWindowBits > params.server_max_window_bits) || typeof opts.clientMaxWindowBits === "number" && (typeof params.client_max_window_bits === "number" ? opts.clientMaxWindowBits > params.client_max_window_bits : !params.client_max_window_bits)) {
            return false;
          }
          return true;
        });
        if (!accepted) {
          throw new Error("None of the extension offers can be accepted");
        }
        if (opts.serverNoContextTakeover) {
          accepted.server_no_context_takeover = true;
        }
        if (opts.clientNoContextTakeover) {
          accepted.client_no_context_takeover = true;
        }
        if (typeof opts.serverMaxWindowBits === "number") {
          accepted.server_max_window_bits = opts.serverMaxWindowBits;
        }
        if (typeof opts.clientMaxWindowBits === "number") {
          accepted.client_max_window_bits = opts.clientMaxWindowBits;
        } else if (accepted.client_max_window_bits === true || opts.clientMaxWindowBits === false) {
          delete accepted.client_max_window_bits;
        }
        return accepted;
      }
      /**
       * Accept the extension negotiation response.
       *
       * @param {Array} response The extension negotiation response
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsClient(response) {
        const params = response[0];
        if (this._options.clientNoContextTakeover === false && params.client_no_context_takeover) {
          throw new Error('Unexpected parameter "client_no_context_takeover"');
        }
        if (!params.client_max_window_bits) {
          if (typeof this._options.clientMaxWindowBits === "number") {
            params.client_max_window_bits = this._options.clientMaxWindowBits;
          }
        } else if (this._options.clientMaxWindowBits === false || typeof this._options.clientMaxWindowBits === "number" && params.client_max_window_bits > this._options.clientMaxWindowBits) {
          throw new Error(
            'Unexpected or invalid parameter "client_max_window_bits"'
          );
        }
        return params;
      }
      /**
       * Normalize parameters.
       *
       * @param {Array} configurations The extension negotiation offers/response
       * @return {Array} The offers/response with normalized parameters
       * @private
       */
      normalizeParams(configurations) {
        configurations.forEach((params) => {
          Object.keys(params).forEach((key) => {
            let value = params[key];
            if (value.length > 1) {
              throw new Error(`Parameter "${key}" must have only a single value`);
            }
            value = value[0];
            if (key === "client_max_window_bits") {
              if (value !== true) {
                if (!windowBitsRegex.test(value)) {
                  throw new TypeError(
                    `Invalid value for parameter "${key}": ${value}`
                  );
                }
                value = +value;
              } else if (!this._isServer) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else if (key === "server_max_window_bits") {
              if (!windowBitsRegex.test(value)) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
              value = +value;
            } else if (key === "client_no_context_takeover" || key === "server_no_context_takeover") {
              if (value !== true) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else {
              throw new Error(`Unknown parameter "${key}"`);
            }
            params[key] = value;
          });
        });
        return configurations;
      }
      /**
       * Decompress data. Concurrency limited.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      decompress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._decompress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Compress data. Concurrency limited.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      compress(data, fin, callback) {
        zlibLimiter.add((done) => {
          this._compress(data, fin, (err, result) => {
            done();
            callback(err, result);
          });
        });
      }
      /**
       * Decompress data.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _decompress(data, fin, callback) {
        const endpoint = this._isServer ? "client" : "server";
        if (!this._inflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._inflate = zlib.createInflateRaw({
            ...this._options.zlibInflateOptions,
            windowBits
          });
          this._inflate[kPerMessageDeflate] = this;
          this._inflate[kTotalLength] = 0;
          this._inflate[kBuffers] = [];
          this._inflate.on("error", inflateOnError);
          this._inflate.on("data", inflateOnData);
        }
        this._inflate[kCallback] = callback;
        this._inflate.write(data);
        if (fin) this._inflate.write(TRAILER);
        this._inflate.flush(() => {
          const err = this._inflate[kError];
          if (err) {
            this._inflate.close();
            this._inflate = null;
            callback(err);
            return;
          }
          const concat = fin ? bufferUtil.concat : bufferUtil.concatSlow;
          const data2 = concat(this._inflate[kBuffers], this._inflate[kTotalLength]);
          if (this._inflate._readableState.endEmitted) {
            this._inflate.close();
            this._inflate = null;
          } else {
            this._inflate[kTotalLength] = 0;
            this._inflate[kBuffers] = [];
            if (fin && this.params[`${endpoint}_no_context_takeover`]) {
              this._inflate.reset();
            }
          }
          callback(null, data2);
        });
      }
      /**
       * Compress data.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _compress(data, fin, callback) {
        const endpoint = this._isServer ? "server" : "client";
        if (!this._deflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._deflate = zlib.createDeflateRaw({
            ...this._options.zlibDeflateOptions,
            windowBits
          });
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          this._deflate.on("data", deflateOnData);
        }
        this._deflate[kCallback] = callback;
        this._deflate.write(data);
        this._deflate.flush(zlib.Z_SYNC_FLUSH, () => {
          if (!this._deflate) {
            return;
          }
          let data2 = bufferUtil.concat(
            this._deflate[kBuffers],
            this._deflate[kTotalLength]
          );
          if (fin) {
            data2 = new FastBuffer(data2.buffer, data2.byteOffset, data2.length - 4);
          }
          this._deflate[kCallback] = null;
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          if (fin && this.params[`${endpoint}_no_context_takeover`]) {
            this._deflate.reset();
          }
          callback(null, data2);
        });
      }
    };
    module2.exports = PerMessageDeflate2;
    function deflateOnData(chunk) {
      this[kBuffers].push(chunk);
      this[kTotalLength] += chunk.length;
    }
    function inflateOnData(chunk) {
      this[kTotalLength] += chunk.length;
      if (this[kPerMessageDeflate]._maxPayload < 1 || this[kTotalLength] <= this[kPerMessageDeflate]._maxPayload) {
        this[kBuffers].push(chunk);
        return;
      }
      this[kError] = new RangeError("Max payload size exceeded");
      this[kError].code = "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH";
      this[kError][kStatusCode] = 1009;
      this.removeListener("data", inflateOnData);
      this.reset();
    }
    function inflateOnError(err) {
      this[kPerMessageDeflate]._inflate = null;
      if (this[kError]) {
        this[kCallback](this[kError]);
        return;
      }
      err[kStatusCode] = 1007;
      this[kCallback](err);
    }
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/validation.js
var require_validation = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/validation.js"(exports2, module2) {
    "use strict";
    var { isUtf8 } = require("buffer");
    var { hasBlob } = require_constants();
    var tokenChars = [
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 0 - 15
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 16 - 31
      0,
      1,
      0,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      1,
      1,
      0,
      1,
      1,
      0,
      // 32 - 47
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      // 48 - 63
      0,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 64 - 79
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      1,
      1,
      // 80 - 95
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 96 - 111
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      1,
      0,
      1,
      0
      // 112 - 127
    ];
    function isValidStatusCode(code) {
      return code >= 1e3 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006 || code >= 3e3 && code <= 4999;
    }
    function _isValidUTF8(buf) {
      const len = buf.length;
      let i = 0;
      while (i < len) {
        if ((buf[i] & 128) === 0) {
          i++;
        } else if ((buf[i] & 224) === 192) {
          if (i + 1 === len || (buf[i + 1] & 192) !== 128 || (buf[i] & 254) === 192) {
            return false;
          }
          i += 2;
        } else if ((buf[i] & 240) === 224) {
          if (i + 2 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || buf[i] === 224 && (buf[i + 1] & 224) === 128 || // Overlong
          buf[i] === 237 && (buf[i + 1] & 224) === 160) {
            return false;
          }
          i += 3;
        } else if ((buf[i] & 248) === 240) {
          if (i + 3 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || (buf[i + 3] & 192) !== 128 || buf[i] === 240 && (buf[i + 1] & 240) === 128 || // Overlong
          buf[i] === 244 && buf[i + 1] > 143 || buf[i] > 244) {
            return false;
          }
          i += 4;
        } else {
          return false;
        }
      }
      return true;
    }
    function isBlob(value) {
      return hasBlob && typeof value === "object" && typeof value.arrayBuffer === "function" && typeof value.type === "string" && typeof value.stream === "function" && (value[Symbol.toStringTag] === "Blob" || value[Symbol.toStringTag] === "File");
    }
    module2.exports = {
      isBlob,
      isValidStatusCode,
      isValidUTF8: _isValidUTF8,
      tokenChars
    };
    if (isUtf8) {
      module2.exports.isValidUTF8 = function(buf) {
        return buf.length < 24 ? _isValidUTF8(buf) : isUtf8(buf);
      };
    } else if (!process.env.WS_NO_UTF_8_VALIDATE) {
      try {
        const isValidUTF8 = require("utf-8-validate");
        module2.exports.isValidUTF8 = function(buf) {
          return buf.length < 32 ? _isValidUTF8(buf) : isValidUTF8(buf);
        };
      } catch (e) {
      }
    }
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/receiver.js
var require_receiver = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/receiver.js"(exports2, module2) {
    "use strict";
    var { Writable } = require("stream");
    var PerMessageDeflate2 = require_permessage_deflate();
    var {
      BINARY_TYPES,
      EMPTY_BUFFER,
      kStatusCode,
      kWebSocket
    } = require_constants();
    var { concat, toArrayBuffer, unmask } = require_buffer_util();
    var { isValidStatusCode, isValidUTF8 } = require_validation();
    var FastBuffer = Buffer[Symbol.species];
    var GET_INFO = 0;
    var GET_PAYLOAD_LENGTH_16 = 1;
    var GET_PAYLOAD_LENGTH_64 = 2;
    var GET_MASK = 3;
    var GET_DATA = 4;
    var INFLATING = 5;
    var DEFER_EVENT = 6;
    var Receiver2 = class extends Writable {
      /**
       * Creates a Receiver instance.
       *
       * @param {Object} [options] Options object
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {String} [options.binaryType=nodebuffer] The type for binary data
       * @param {Object} [options.extensions] An object containing the negotiated
       *     extensions
       * @param {Boolean} [options.isServer=false] Specifies whether to operate in
       *     client or server mode
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       */
      constructor(options = {}) {
        super();
        this._allowSynchronousEvents = options.allowSynchronousEvents !== void 0 ? options.allowSynchronousEvents : true;
        this._binaryType = options.binaryType || BINARY_TYPES[0];
        this._extensions = options.extensions || {};
        this._isServer = !!options.isServer;
        this._maxBufferedChunks = options.maxBufferedChunks | 0;
        this._maxFragments = options.maxFragments | 0;
        this._maxPayload = options.maxPayload | 0;
        this._skipUTF8Validation = !!options.skipUTF8Validation;
        this[kWebSocket] = void 0;
        this._bufferedBytes = 0;
        this._buffers = [];
        this._compressed = false;
        this._payloadLength = 0;
        this._mask = void 0;
        this._fragmented = 0;
        this._masked = false;
        this._fin = false;
        this._opcode = 0;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._numFragments = 0;
        this._fragments = [];
        this._errored = false;
        this._loop = false;
        this._state = GET_INFO;
      }
      /**
       * Implements `Writable.prototype._write()`.
       *
       * @param {Buffer} chunk The chunk of data to write
       * @param {String} encoding The character encoding of `chunk`
       * @param {Function} cb Callback
       * @private
       */
      _write(chunk, encoding, cb) {
        if (this._errored || this._opcode === 8 && this._state === GET_INFO) {
          cb();
          return;
        }
        if (this._maxBufferedChunks > 0 && this._buffers.length >= this._maxBufferedChunks) {
          cb(
            this.createError(
              RangeError,
              "Too many buffered chunks",
              false,
              1008,
              "WS_ERR_TOO_MANY_BUFFERED_PARTS"
            )
          );
          return;
        }
        this._bufferedBytes += chunk.length;
        this._buffers.push(chunk);
        this.startLoop(cb);
      }
      /**
       * Consumes `n` bytes from the buffered data.
       *
       * @param {Number} n The number of bytes to consume
       * @return {Buffer} The consumed bytes
       * @private
       */
      consume(n) {
        this._bufferedBytes -= n;
        if (n === this._buffers[0].length) {
          const buf = this._buffers.shift();
          if (!this._fin && !this._compressed && this._state === GET_DATA && buf.length !== buf.buffer.byteLength) {
            const dst2 = Buffer.allocUnsafeSlow(n);
            dst2.set(buf);
            return dst2;
          }
          return buf;
        }
        if (n < this._buffers[0].length) {
          const buf = this._buffers[0];
          this._buffers[0] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + n,
            buf.length - n
          );
          if (!this._fin && !this._compressed && this._state === GET_DATA) {
            const dst2 = Buffer.allocUnsafeSlow(n);
            dst2.set(new Uint8Array(buf.buffer, buf.byteOffset, n));
            return dst2;
          }
          return new FastBuffer(buf.buffer, buf.byteOffset, n);
        }
        let dst;
        if (!this._fin && !this._compressed && this._state === GET_DATA) {
          dst = Buffer.allocUnsafeSlow(n);
        } else {
          dst = Buffer.allocUnsafe(n);
        }
        do {
          const buf = this._buffers[0];
          const offset = dst.length - n;
          if (n >= buf.length) {
            dst.set(this._buffers.shift(), offset);
          } else {
            dst.set(new Uint8Array(buf.buffer, buf.byteOffset, n), offset);
            this._buffers[0] = new FastBuffer(
              buf.buffer,
              buf.byteOffset + n,
              buf.length - n
            );
          }
          n -= buf.length;
        } while (n > 0);
        return dst;
      }
      /**
       * Starts the parsing loop.
       *
       * @param {Function} cb Callback
       * @private
       */
      startLoop(cb) {
        this._loop = true;
        do {
          switch (this._state) {
            case GET_INFO:
              this.getInfo(cb);
              break;
            case GET_PAYLOAD_LENGTH_16:
              this.getPayloadLength16(cb);
              break;
            case GET_PAYLOAD_LENGTH_64:
              this.getPayloadLength64(cb);
              break;
            case GET_MASK:
              this.getMask();
              break;
            case GET_DATA:
              this.getData(cb);
              break;
            case INFLATING:
            case DEFER_EVENT:
              this._loop = false;
              return;
          }
        } while (this._loop);
        if (!this._errored) cb();
      }
      /**
       * Reads the first two bytes of a frame.
       *
       * @param {Function} cb Callback
       * @private
       */
      getInfo(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        let buf = this._buffers[0];
        if (buf.length > 2) {
          this._bufferedBytes -= 2;
          this._buffers[0] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + 2,
            buf.length - 2
          );
        } else {
          buf = this.consume(2);
        }
        if ((buf[0] & 48) !== 0) {
          const error2 = this.createError(
            RangeError,
            "RSV2 and RSV3 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_2_3"
          );
          cb(error2);
          return;
        }
        const compressed = (buf[0] & 64) === 64;
        if (compressed && !this._extensions[PerMessageDeflate2.extensionName]) {
          const error2 = this.createError(
            RangeError,
            "RSV1 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_1"
          );
          cb(error2);
          return;
        }
        this._fin = (buf[0] & 128) === 128;
        this._opcode = buf[0] & 15;
        this._payloadLength = buf[1] & 127;
        if (this._opcode === 0) {
          if (compressed) {
            const error2 = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error2);
            return;
          }
          if (!this._fragmented) {
            const error2 = this.createError(
              RangeError,
              "invalid opcode 0",
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error2);
            return;
          }
          this._opcode = this._fragmented;
        } else if (this._opcode === 1 || this._opcode === 2) {
          if (this._fragmented) {
            const error2 = this.createError(
              RangeError,
              `invalid opcode ${this._opcode}`,
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error2);
            return;
          }
          this._compressed = compressed;
        } else if (this._opcode > 7 && this._opcode < 11) {
          if (!this._fin) {
            const error2 = this.createError(
              RangeError,
              "FIN must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_FIN"
            );
            cb(error2);
            return;
          }
          if (compressed) {
            const error2 = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error2);
            return;
          }
          if (this._payloadLength > 125 || this._opcode === 8 && this._payloadLength === 1) {
            const error2 = this.createError(
              RangeError,
              `invalid payload length ${this._payloadLength}`,
              true,
              1002,
              "WS_ERR_INVALID_CONTROL_PAYLOAD_LENGTH"
            );
            cb(error2);
            return;
          }
        } else {
          const error2 = this.createError(
            RangeError,
            `invalid opcode ${this._opcode}`,
            true,
            1002,
            "WS_ERR_INVALID_OPCODE"
          );
          cb(error2);
          return;
        }
        if (!this._fin && !this._fragmented) this._fragmented = this._opcode;
        this._masked = (buf[1] & 128) === 128;
        if (this._isServer) {
          if (!this._masked) {
            const error2 = this.createError(
              RangeError,
              "MASK must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_MASK"
            );
            cb(error2);
            return;
          }
        } else if (this._masked) {
          const error2 = this.createError(
            RangeError,
            "MASK must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_MASK"
          );
          cb(error2);
          return;
        }
        if (this._payloadLength === 126) this._state = GET_PAYLOAD_LENGTH_16;
        else if (this._payloadLength === 127) this._state = GET_PAYLOAD_LENGTH_64;
        else this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+16).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength16(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        this._payloadLength = this.consume(2).readUInt16BE(0);
        this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+64).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength64(cb) {
        if (this._bufferedBytes < 8) {
          this._loop = false;
          return;
        }
        const buf = this.consume(8);
        const num = buf.readUInt32BE(0);
        if (num > Math.pow(2, 53 - 32) - 1) {
          const error2 = this.createError(
            RangeError,
            "Unsupported WebSocket frame: payload length > 2^53 - 1",
            false,
            1009,
            "WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH"
          );
          cb(error2);
          return;
        }
        this._payloadLength = num * Math.pow(2, 32) + buf.readUInt32BE(4);
        this.haveLength(cb);
      }
      /**
       * Payload length has been read.
       *
       * @param {Function} cb Callback
       * @private
       */
      haveLength(cb) {
        if (this._payloadLength && this._opcode < 8) {
          this._totalPayloadLength += this._payloadLength;
          if (this._totalPayloadLength > this._maxPayload && this._maxPayload > 0) {
            const error2 = this.createError(
              RangeError,
              "Max payload size exceeded",
              false,
              1009,
              "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
            );
            cb(error2);
            return;
          }
        }
        if (this._masked) this._state = GET_MASK;
        else this._state = GET_DATA;
      }
      /**
       * Reads mask bytes.
       *
       * @private
       */
      getMask() {
        if (this._bufferedBytes < 4) {
          this._loop = false;
          return;
        }
        this._mask = this.consume(4);
        this._state = GET_DATA;
      }
      /**
       * Reads data bytes.
       *
       * @param {Function} cb Callback
       * @private
       */
      getData(cb) {
        let data = EMPTY_BUFFER;
        if (this._payloadLength) {
          if (this._bufferedBytes < this._payloadLength) {
            this._loop = false;
            return;
          }
          data = this.consume(this._payloadLength);
          if (this._masked && (this._mask[0] | this._mask[1] | this._mask[2] | this._mask[3]) !== 0) {
            unmask(data, this._mask);
          }
        }
        this._mask = void 0;
        if (this._opcode > 7) {
          this.controlMessage(data, cb);
          return;
        }
        if (this._maxFragments > 0 && ++this._numFragments > this._maxFragments) {
          const error2 = this.createError(
            RangeError,
            "Too many message fragments",
            false,
            1008,
            "WS_ERR_TOO_MANY_BUFFERED_PARTS"
          );
          cb(error2);
          return;
        }
        if (this._compressed) {
          this._state = INFLATING;
          this.decompress(data, cb);
          return;
        }
        if (data.length) {
          this._messageLength = this._totalPayloadLength;
          this._fragments.push(data);
        }
        this.dataMessage(cb);
      }
      /**
       * Decompresses data.
       *
       * @param {Buffer} data Compressed data
       * @param {Function} cb Callback
       * @private
       */
      decompress(data, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        perMessageDeflate.decompress(data, this._fin, (err, buf) => {
          if (err) return cb(err);
          if (buf.length) {
            this._messageLength += buf.length;
            if (this._messageLength > this._maxPayload && this._maxPayload > 0) {
              const error2 = this.createError(
                RangeError,
                "Max payload size exceeded",
                false,
                1009,
                "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
              );
              cb(error2);
              return;
            }
            this._fragments.push(buf);
          }
          this.dataMessage(cb);
          if (this._state === GET_INFO) this.startLoop(cb);
        });
      }
      /**
       * Handles a data message.
       *
       * @param {Function} cb Callback
       * @private
       */
      dataMessage(cb) {
        if (!this._fin) {
          this._state = GET_INFO;
          return;
        }
        const messageLength = this._messageLength;
        const fragments = this._fragments;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._fragmented = 0;
        this._numFragments = 0;
        this._fragments = [];
        if (this._opcode === 2) {
          let data;
          if (this._binaryType === "nodebuffer") {
            data = concat(fragments, messageLength);
          } else if (this._binaryType === "arraybuffer") {
            data = toArrayBuffer(concat(fragments, messageLength));
          } else if (this._binaryType === "blob") {
            data = new Blob(fragments);
          } else {
            data = fragments;
          }
          if (this._allowSynchronousEvents) {
            this.emit("message", data, true);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", data, true);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        } else {
          const buf = concat(fragments, messageLength);
          if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
            const error2 = this.createError(
              Error,
              "invalid UTF-8 sequence",
              true,
              1007,
              "WS_ERR_INVALID_UTF8"
            );
            cb(error2);
            return;
          }
          if (this._state === INFLATING || this._allowSynchronousEvents) {
            this.emit("message", buf, false);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", buf, false);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        }
      }
      /**
       * Handles a control message.
       *
       * @param {Buffer} data Data to handle
       * @return {(Error|RangeError|undefined)} A possible error
       * @private
       */
      controlMessage(data, cb) {
        if (this._opcode === 8) {
          if (data.length === 0) {
            this._loop = false;
            this.emit("conclude", 1005, EMPTY_BUFFER);
            this.end();
          } else {
            const code = data.readUInt16BE(0);
            if (!isValidStatusCode(code)) {
              const error2 = this.createError(
                RangeError,
                `invalid status code ${code}`,
                true,
                1002,
                "WS_ERR_INVALID_CLOSE_CODE"
              );
              cb(error2);
              return;
            }
            const buf = new FastBuffer(
              data.buffer,
              data.byteOffset + 2,
              data.length - 2
            );
            if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
              const error2 = this.createError(
                Error,
                "invalid UTF-8 sequence",
                true,
                1007,
                "WS_ERR_INVALID_UTF8"
              );
              cb(error2);
              return;
            }
            this._loop = false;
            this.emit("conclude", code, buf);
            this.end();
          }
          this._state = GET_INFO;
          return;
        }
        if (this._allowSynchronousEvents) {
          this.emit(this._opcode === 9 ? "ping" : "pong", data);
          this._state = GET_INFO;
        } else {
          this._state = DEFER_EVENT;
          setImmediate(() => {
            this.emit(this._opcode === 9 ? "ping" : "pong", data);
            this._state = GET_INFO;
            this.startLoop(cb);
          });
        }
      }
      /**
       * Builds an error object.
       *
       * @param {function(new:Error|RangeError)} ErrorCtor The error constructor
       * @param {String} message The error message
       * @param {Boolean} prefix Specifies whether or not to add a default prefix to
       *     `message`
       * @param {Number} statusCode The status code
       * @param {String} errorCode The exposed error code
       * @return {(Error|RangeError)} The error
       * @private
       */
      createError(ErrorCtor, message, prefix, statusCode, errorCode) {
        this._loop = false;
        this._errored = true;
        const err = new ErrorCtor(
          prefix ? `Invalid WebSocket frame: ${message}` : message
        );
        Error.captureStackTrace(err, this.createError);
        err.code = errorCode;
        err[kStatusCode] = statusCode;
        return err;
      }
    };
    module2.exports = Receiver2;
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/sender.js
var require_sender = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/sender.js"(exports2, module2) {
    "use strict";
    var { Duplex } = require("stream");
    var { randomFillSync } = require("crypto");
    var {
      types: { isUint8Array }
    } = require("util");
    var PerMessageDeflate2 = require_permessage_deflate();
    var { EMPTY_BUFFER, kWebSocket, NOOP } = require_constants();
    var { isBlob, isValidStatusCode } = require_validation();
    var { mask: applyMask, toBuffer } = require_buffer_util();
    var kByteLength = /* @__PURE__ */ Symbol("kByteLength");
    var maskBuffer = Buffer.alloc(4);
    var RANDOM_POOL_SIZE = 8 * 1024;
    var randomPool;
    var randomPoolPointer = RANDOM_POOL_SIZE;
    var DEFAULT = 0;
    var DEFLATING = 1;
    var GET_BLOB_DATA = 2;
    var Sender2 = class _Sender {
      /**
       * Creates a Sender instance.
       *
       * @param {Duplex} socket The connection socket
       * @param {Object} [extensions] An object containing the negotiated extensions
       * @param {Function} [generateMask] The function used to generate the masking
       *     key
       */
      constructor(socket2, extensions, generateMask) {
        this._extensions = extensions || {};
        if (generateMask) {
          this._generateMask = generateMask;
          this._maskBuffer = Buffer.alloc(4);
        }
        this._socket = socket2;
        this._firstFragment = true;
        this._compress = false;
        this._bufferedBytes = 0;
        this._queue = [];
        this._state = DEFAULT;
        this.onerror = NOOP;
        this[kWebSocket] = void 0;
      }
      /**
       * Frames a piece of data according to the HyBi WebSocket protocol.
       *
       * @param {(Buffer|String)} data The data to frame
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @return {(Buffer|String)[]} The framed data
       * @public
       */
      static frame(data, options) {
        let mask;
        let merge2 = false;
        let offset = 2;
        let skipMasking = false;
        if (options.mask) {
          mask = options.maskBuffer || maskBuffer;
          if (options.generateMask) {
            options.generateMask(mask);
          } else {
            if (randomPoolPointer === RANDOM_POOL_SIZE) {
              if (randomPool === void 0) {
                randomPool = Buffer.alloc(RANDOM_POOL_SIZE);
              }
              randomFillSync(randomPool, 0, RANDOM_POOL_SIZE);
              randomPoolPointer = 0;
            }
            mask[0] = randomPool[randomPoolPointer++];
            mask[1] = randomPool[randomPoolPointer++];
            mask[2] = randomPool[randomPoolPointer++];
            mask[3] = randomPool[randomPoolPointer++];
          }
          skipMasking = (mask[0] | mask[1] | mask[2] | mask[3]) === 0;
          offset = 6;
        }
        let dataLength;
        if (typeof data === "string") {
          if ((!options.mask || skipMasking) && options[kByteLength] !== void 0) {
            dataLength = options[kByteLength];
          } else {
            data = Buffer.from(data);
            dataLength = data.length;
          }
        } else {
          dataLength = data.length;
          merge2 = options.mask && options.readOnly && !skipMasking;
        }
        let payloadLength = dataLength;
        if (dataLength >= 65536) {
          offset += 8;
          payloadLength = 127;
        } else if (dataLength > 125) {
          offset += 2;
          payloadLength = 126;
        }
        const target = Buffer.allocUnsafe(merge2 ? dataLength + offset : offset);
        target[0] = options.fin ? options.opcode | 128 : options.opcode;
        if (options.rsv1) target[0] |= 64;
        target[1] = payloadLength;
        if (payloadLength === 126) {
          target.writeUInt16BE(dataLength, 2);
        } else if (payloadLength === 127) {
          target[2] = target[3] = 0;
          target.writeUIntBE(dataLength, 4, 6);
        }
        if (!options.mask) {
          return dataLength ? [target, data] : [target];
        }
        target[1] |= 128;
        target[offset - 4] = mask[0];
        target[offset - 3] = mask[1];
        target[offset - 2] = mask[2];
        target[offset - 1] = mask[3];
        if (!dataLength) return [target];
        if (skipMasking) return [target, data];
        if (merge2) {
          applyMask(data, mask, target, offset, dataLength);
          return [target];
        }
        applyMask(data, mask, data, 0, dataLength);
        return [target, data];
      }
      /**
       * Sends a close message to the other peer.
       *
       * @param {Number} [code] The status code component of the body
       * @param {(String|Buffer)} [data] The message component of the body
       * @param {Boolean} [mask=false] Specifies whether or not to mask the message
       * @param {Function} [cb] Callback
       * @public
       */
      close(code, data, mask, cb) {
        let buf;
        if (code === void 0) {
          buf = EMPTY_BUFFER;
        } else if (typeof code !== "number" || !isValidStatusCode(code)) {
          throw new TypeError("First argument must be a valid error code number");
        } else if (data === void 0 || !data.length) {
          buf = Buffer.allocUnsafe(2);
          buf.writeUInt16BE(code, 0);
        } else {
          const length = Buffer.byteLength(data);
          if (length > 123) {
            throw new RangeError("The message must not be greater than 123 bytes");
          }
          buf = Buffer.allocUnsafe(2 + length);
          buf.writeUInt16BE(code, 0);
          if (typeof data === "string") {
            buf.write(data, 2);
          } else if (isUint8Array(data)) {
            buf.set(data, 2);
          } else {
            throw new TypeError("Second argument must be a string or a Uint8Array");
          }
        }
        const options = {
          [kByteLength]: buf.length,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 8,
          readOnly: false,
          rsv1: false
        };
        if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, buf, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(buf, options), cb);
        }
      }
      /**
       * Sends a ping message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      ping(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 9,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a pong message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      pong(data, mask, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask,
          maskBuffer: this._maskBuffer,
          opcode: 10,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a data message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Object} options Options object
       * @param {Boolean} [options.binary=false] Specifies whether `data` is binary
       *     or text
       * @param {Boolean} [options.compress=false] Specifies whether or not to
       *     compress `data`
       * @param {Boolean} [options.fin=false] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Function} [cb] Callback
       * @public
       */
      send(data, options, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        let opcode = options.binary ? 2 : 1;
        let rsv1 = options.compress;
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (this._firstFragment) {
          this._firstFragment = false;
          if (rsv1 && perMessageDeflate && perMessageDeflate.params[perMessageDeflate._isServer ? "server_no_context_takeover" : "client_no_context_takeover"]) {
            rsv1 = byteLength >= perMessageDeflate._threshold;
          }
          this._compress = rsv1;
        } else {
          rsv1 = false;
          opcode = 0;
        }
        if (options.fin) this._firstFragment = true;
        const opts = {
          [kByteLength]: byteLength,
          fin: options.fin,
          generateMask: this._generateMask,
          mask: options.mask,
          maskBuffer: this._maskBuffer,
          opcode,
          readOnly,
          rsv1
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, this._compress, opts, cb]);
          } else {
            this.getBlobData(data, this._compress, opts, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, this._compress, opts, cb]);
        } else {
          this.dispatch(data, this._compress, opts, cb);
        }
      }
      /**
       * Gets the contents of a blob as binary data.
       *
       * @param {Blob} blob The blob
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     the data
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      getBlobData(blob, compress, options, cb) {
        this._bufferedBytes += options[kByteLength];
        this._state = GET_BLOB_DATA;
        blob.arrayBuffer().then((arrayBuffer) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while the blob was being read"
            );
            process.nextTick(callCallbacks, this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          const data = toBuffer(arrayBuffer);
          if (!compress) {
            this._state = DEFAULT;
            this.sendFrame(_Sender.frame(data, options), cb);
            this.dequeue();
          } else {
            this.dispatch(data, compress, options, cb);
          }
        }).catch((err) => {
          process.nextTick(onError, this, err, cb);
        });
      }
      /**
       * Dispatches a message.
       *
       * @param {(Buffer|String)} data The message to send
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     `data`
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      dispatch(data, compress, options, cb) {
        if (!compress) {
          this.sendFrame(_Sender.frame(data, options), cb);
          return;
        }
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        this._bufferedBytes += options[kByteLength];
        this._state = DEFLATING;
        perMessageDeflate.compress(data, options.fin, (_, buf) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while data was being compressed"
            );
            callCallbacks(this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          this._state = DEFAULT;
          options.readOnly = false;
          this.sendFrame(_Sender.frame(buf, options), cb);
          this.dequeue();
        });
      }
      /**
       * Executes queued send operations.
       *
       * @private
       */
      dequeue() {
        while (this._state === DEFAULT && this._queue.length) {
          const params = this._queue.shift();
          this._bufferedBytes -= params[3][kByteLength];
          Reflect.apply(params[0], this, params.slice(1));
        }
      }
      /**
       * Enqueues a send operation.
       *
       * @param {Array} params Send operation parameters.
       * @private
       */
      enqueue(params) {
        this._bufferedBytes += params[3][kByteLength];
        this._queue.push(params);
      }
      /**
       * Sends a frame.
       *
       * @param {(Buffer | String)[]} list The frame to send
       * @param {Function} [cb] Callback
       * @private
       */
      sendFrame(list, cb) {
        if (list.length === 2) {
          this._socket.cork();
          this._socket.write(list[0]);
          this._socket.write(list[1], cb);
          this._socket.uncork();
        } else {
          this._socket.write(list[0], cb);
        }
      }
    };
    module2.exports = Sender2;
    function callCallbacks(sender, err, cb) {
      if (typeof cb === "function") cb(err);
      for (let i = 0; i < sender._queue.length; i++) {
        const params = sender._queue[i];
        const callback = params[params.length - 1];
        if (typeof callback === "function") callback(err);
      }
    }
    function onError(sender, err, cb) {
      callCallbacks(sender, err, cb);
      sender.onerror(err);
    }
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/event-target.js
var require_event_target = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/event-target.js"(exports2, module2) {
    "use strict";
    var { kForOnEventAttribute, kListener } = require_constants();
    var kCode = /* @__PURE__ */ Symbol("kCode");
    var kData = /* @__PURE__ */ Symbol("kData");
    var kError = /* @__PURE__ */ Symbol("kError");
    var kMessage = /* @__PURE__ */ Symbol("kMessage");
    var kReason = /* @__PURE__ */ Symbol("kReason");
    var kTarget = /* @__PURE__ */ Symbol("kTarget");
    var kType = /* @__PURE__ */ Symbol("kType");
    var kWasClean = /* @__PURE__ */ Symbol("kWasClean");
    var Event = class {
      /**
       * Create a new `Event`.
       *
       * @param {String} type The name of the event
       * @throws {TypeError} If the `type` argument is not specified
       */
      constructor(type) {
        this[kTarget] = null;
        this[kType] = type;
      }
      /**
       * @type {*}
       */
      get target() {
        return this[kTarget];
      }
      /**
       * @type {String}
       */
      get type() {
        return this[kType];
      }
    };
    Object.defineProperty(Event.prototype, "target", { enumerable: true });
    Object.defineProperty(Event.prototype, "type", { enumerable: true });
    var CloseEvent = class extends Event {
      /**
       * Create a new `CloseEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {Number} [options.code=0] The status code explaining why the
       *     connection was closed
       * @param {String} [options.reason=''] A human-readable string explaining why
       *     the connection was closed
       * @param {Boolean} [options.wasClean=false] Indicates whether or not the
       *     connection was cleanly closed
       */
      constructor(type, options = {}) {
        super(type);
        this[kCode] = options.code === void 0 ? 0 : options.code;
        this[kReason] = options.reason === void 0 ? "" : options.reason;
        this[kWasClean] = options.wasClean === void 0 ? false : options.wasClean;
      }
      /**
       * @type {Number}
       */
      get code() {
        return this[kCode];
      }
      /**
       * @type {String}
       */
      get reason() {
        return this[kReason];
      }
      /**
       * @type {Boolean}
       */
      get wasClean() {
        return this[kWasClean];
      }
    };
    Object.defineProperty(CloseEvent.prototype, "code", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "reason", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "wasClean", { enumerable: true });
    var ErrorEvent = class extends Event {
      /**
       * Create a new `ErrorEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.error=null] The error that generated this event
       * @param {String} [options.message=''] The error message
       */
      constructor(type, options = {}) {
        super(type);
        this[kError] = options.error === void 0 ? null : options.error;
        this[kMessage] = options.message === void 0 ? "" : options.message;
      }
      /**
       * @type {*}
       */
      get error() {
        return this[kError];
      }
      /**
       * @type {String}
       */
      get message() {
        return this[kMessage];
      }
    };
    Object.defineProperty(ErrorEvent.prototype, "error", { enumerable: true });
    Object.defineProperty(ErrorEvent.prototype, "message", { enumerable: true });
    var MessageEvent = class extends Event {
      /**
       * Create a new `MessageEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.data=null] The message content
       */
      constructor(type, options = {}) {
        super(type);
        this[kData] = options.data === void 0 ? null : options.data;
      }
      /**
       * @type {*}
       */
      get data() {
        return this[kData];
      }
    };
    Object.defineProperty(MessageEvent.prototype, "data", { enumerable: true });
    var EventTarget = {
      /**
       * Register an event listener.
       *
       * @param {String} type A string representing the event type to listen for
       * @param {(Function|Object)} handler The listener to add
       * @param {Object} [options] An options object specifies characteristics about
       *     the event listener
       * @param {Boolean} [options.once=false] A `Boolean` indicating that the
       *     listener should be invoked at most once after being added. If `true`,
       *     the listener would be automatically removed when invoked.
       * @public
       */
      addEventListener(type, handler, options = {}) {
        for (const listener of this.listeners(type)) {
          if (!options[kForOnEventAttribute] && listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            return;
          }
        }
        let wrapper;
        if (type === "message") {
          wrapper = function onMessage(data, isBinary) {
            const event2 = new MessageEvent("message", {
              data: isBinary ? data : data.toString()
            });
            event2[kTarget] = this;
            callListener(handler, this, event2);
          };
        } else if (type === "close") {
          wrapper = function onClose(code, message) {
            const event2 = new CloseEvent("close", {
              code,
              reason: message.toString(),
              wasClean: this._closeFrameReceived && this._closeFrameSent
            });
            event2[kTarget] = this;
            callListener(handler, this, event2);
          };
        } else if (type === "error") {
          wrapper = function onError(error2) {
            const event2 = new ErrorEvent("error", {
              error: error2,
              message: error2.message
            });
            event2[kTarget] = this;
            callListener(handler, this, event2);
          };
        } else if (type === "open") {
          wrapper = function onOpen() {
            const event2 = new Event("open");
            event2[kTarget] = this;
            callListener(handler, this, event2);
          };
        } else {
          return;
        }
        wrapper[kForOnEventAttribute] = !!options[kForOnEventAttribute];
        wrapper[kListener] = handler;
        if (options.once) {
          this.once(type, wrapper);
        } else {
          this.on(type, wrapper);
        }
      },
      /**
       * Remove an event listener.
       *
       * @param {String} type A string representing the event type to remove
       * @param {(Function|Object)} handler The listener to remove
       * @public
       */
      removeEventListener(type, handler) {
        for (const listener of this.listeners(type)) {
          if (listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            this.removeListener(type, listener);
            break;
          }
        }
      }
    };
    module2.exports = {
      CloseEvent,
      ErrorEvent,
      Event,
      EventTarget,
      MessageEvent
    };
    function callListener(listener, thisArg, event2) {
      if (typeof listener === "object" && listener.handleEvent) {
        listener.handleEvent.call(listener, event2);
      } else {
        listener.call(thisArg, event2);
      }
    }
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/extension.js
var require_extension = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/extension.js"(exports2, module2) {
    "use strict";
    var { tokenChars } = require_validation();
    function push(dest, name, elem) {
      if (dest[name] === void 0) dest[name] = [elem];
      else dest[name].push(elem);
    }
    function parse2(header) {
      const offers = /* @__PURE__ */ Object.create(null);
      let params = /* @__PURE__ */ Object.create(null);
      let mustUnescape = false;
      let isEscaping = false;
      let inQuotes = false;
      let extensionName;
      let paramName;
      let start = -1;
      let code = -1;
      let end = -1;
      let i = 0;
      for (; i < header.length; i++) {
        code = header.charCodeAt(i);
        if (extensionName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (i !== 0 && (code === 32 || code === 9)) {
            if (end === -1 && start !== -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            const name = header.slice(start, end);
            if (code === 44) {
              push(offers, name, params);
              params = /* @__PURE__ */ Object.create(null);
            } else {
              extensionName = name;
            }
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else if (paramName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (code === 32 || code === 9) {
            if (end === -1 && start !== -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            push(params, header.slice(start, end), true);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            start = end = -1;
          } else if (code === 61 && start !== -1 && end === -1) {
            paramName = header.slice(start, i);
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else {
          if (isEscaping) {
            if (tokenChars[code] !== 1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (start === -1) start = i;
            else if (!mustUnescape) mustUnescape = true;
            isEscaping = false;
          } else if (inQuotes) {
            if (tokenChars[code] === 1) {
              if (start === -1) start = i;
            } else if (code === 34 && start !== -1) {
              inQuotes = false;
              end = i;
            } else if (code === 92) {
              isEscaping = true;
            } else {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
          } else if (code === 34 && header.charCodeAt(i - 1) === 61) {
            inQuotes = true;
          } else if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (start !== -1 && (code === 32 || code === 9)) {
            if (end === -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            let value = header.slice(start, end);
            if (mustUnescape) {
              value = value.replace(/\\/g, "");
              mustUnescape = false;
            }
            push(params, paramName, value);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            paramName = void 0;
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        }
      }
      if (start === -1 || inQuotes || code === 32 || code === 9) {
        throw new SyntaxError("Unexpected end of input");
      }
      if (end === -1) end = i;
      const token = header.slice(start, end);
      if (extensionName === void 0) {
        push(offers, token, params);
      } else {
        if (paramName === void 0) {
          push(params, token, true);
        } else if (mustUnescape) {
          push(params, paramName, token.replace(/\\/g, ""));
        } else {
          push(params, paramName, token);
        }
        push(offers, extensionName, params);
      }
      return offers;
    }
    function format(extensions) {
      return Object.keys(extensions).map((extension2) => {
        let configurations = extensions[extension2];
        if (!Array.isArray(configurations)) configurations = [configurations];
        return configurations.map((params) => {
          return [extension2].concat(
            Object.keys(params).map((k) => {
              let values = params[k];
              if (!Array.isArray(values)) values = [values];
              return values.map((v) => v === true ? k : `${k}=${v}`).join("; ");
            })
          ).join("; ");
        }).join(", ");
      }).join(", ");
    }
    module2.exports = { format, parse: parse2 };
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/websocket.js
var require_websocket = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/websocket.js"(exports2, module2) {
    "use strict";
    var EventEmitter = require("events");
    var https = require("https");
    var http = require("http");
    var net = require("net");
    var querystring = require("querystring");
    var tls = require("tls");
    var { randomBytes: randomBytes2, createHash: createHash2 } = require("crypto");
    var { Duplex, Readable } = require("stream");
    var { URL: URL2 } = require("url");
    var PerMessageDeflate2 = require_permessage_deflate();
    var Receiver2 = require_receiver();
    var Sender2 = require_sender();
    var { isBlob } = require_validation();
    var {
      BINARY_TYPES,
      CLOSE_TIMEOUT,
      EMPTY_BUFFER,
      GUID,
      kForOnEventAttribute,
      kListener,
      kStatusCode,
      kWebSocket,
      NOOP
    } = require_constants();
    var {
      EventTarget: { addEventListener, removeEventListener }
    } = require_event_target();
    var { format, parse: parse2 } = require_extension();
    var { toBuffer } = require_buffer_util();
    var kAborted = /* @__PURE__ */ Symbol("kAborted");
    var protocolVersions = [8, 13];
    var readyStates = ["CONNECTING", "OPEN", "CLOSING", "CLOSED"];
    var subprotocolRegex = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;
    var WebSocket2 = class _WebSocket extends EventEmitter {
      /**
       * Create a new `WebSocket`.
       *
       * @param {(String|URL)} address The URL to which to connect
       * @param {(String|String[])} [protocols] The subprotocols
       * @param {Object} [options] Connection options
       */
      constructor(address, protocols, options) {
        super();
        this._binaryType = BINARY_TYPES[0];
        this._closeCode = 1006;
        this._closeFrameReceived = false;
        this._closeFrameSent = false;
        this._closeMessage = EMPTY_BUFFER;
        this._closeTimer = null;
        this._errorEmitted = false;
        this._extensions = {};
        this._paused = false;
        this._protocol = "";
        this._readyState = _WebSocket.CONNECTING;
        this._receiver = null;
        this._sender = null;
        this._socket = null;
        if (address !== null) {
          this._bufferedAmount = 0;
          this._isServer = false;
          this._redirects = 0;
          if (protocols === void 0) {
            if (!options || options.protocols === void 0) {
              protocols = [];
            } else if (Array.isArray(options.protocols)) {
              protocols = options.protocols;
            } else {
              protocols = [options.protocols];
            }
          } else if (!Array.isArray(protocols)) {
            if (typeof protocols === "object" && protocols !== null) {
              options = protocols;
              if (options.protocols === void 0) {
                protocols = [];
              } else if (Array.isArray(options.protocols)) {
                protocols = options.protocols;
              } else {
                protocols = [options.protocols];
              }
            } else {
              protocols = [protocols];
            }
          }
          options = initAsClient(this, address, protocols, options);
        } else {
          this._isServer = true;
        }
        if (options.autoPong) {
          this._autoPong = true;
          this._autoPongComplete = () => autoPongComplete(this);
          this._pendingAutoPongs = 0;
          this._maxPendingAutoPongs = options.maxPendingAutoPongs | 0;
        }
        this._closeTimeout = options.closeTimeout;
      }
      /**
       * For historical reasons, the custom "nodebuffer" type is used by the default
       * instead of "blob".
       *
       * @type {String}
       */
      get binaryType() {
        return this._binaryType;
      }
      set binaryType(type) {
        if (!BINARY_TYPES.includes(type)) return;
        this._binaryType = type;
        if (this._receiver) this._receiver._binaryType = type;
      }
      /**
       * @type {Number}
       */
      get bufferedAmount() {
        if (!this._socket) return this._bufferedAmount;
        return this._socket._writableState.length + this._sender._bufferedBytes;
      }
      /**
       * @type {String}
       */
      get extensions() {
        return Object.keys(this._extensions).join();
      }
      /**
       * @type {Boolean}
       */
      get isPaused() {
        return this._paused;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onclose() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onerror() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onopen() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onmessage() {
        return null;
      }
      /**
       * @type {String}
       */
      get protocol() {
        return this._protocol;
      }
      /**
       * @type {Number}
       */
      get readyState() {
        return this._readyState;
      }
      /**
       * @type {String}
       */
      get url() {
        return this._url;
      }
      /**
       * Set up the socket and the internal resources.
       *
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Object} options Options object
       * @param {Boolean} [options.allowSynchronousEvents=false] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message size
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @private
       */
      setSocket(socket2, head, options) {
        const receiver = new Receiver2({
          allowSynchronousEvents: options.allowSynchronousEvents,
          binaryType: this.binaryType,
          extensions: this._extensions,
          isServer: this._isServer,
          maxBufferedChunks: options.maxBufferedChunks,
          maxFragments: options.maxFragments,
          maxPayload: options.maxPayload,
          skipUTF8Validation: options.skipUTF8Validation
        });
        const sender = new Sender2(socket2, this._extensions, options.generateMask);
        this._receiver = receiver;
        this._sender = sender;
        this._socket = socket2;
        receiver[kWebSocket] = this;
        sender[kWebSocket] = this;
        socket2[kWebSocket] = this;
        receiver.on("conclude", receiverOnConclude);
        receiver.on("drain", receiverOnDrain);
        receiver.on("error", receiverOnError);
        receiver.on("message", receiverOnMessage);
        receiver.on("ping", receiverOnPing);
        receiver.on("pong", receiverOnPong);
        sender.onerror = senderOnError;
        if (socket2.setTimeout) socket2.setTimeout(0);
        if (socket2.setNoDelay) socket2.setNoDelay();
        if (head.length > 0) socket2.unshift(head);
        socket2.on("close", socketOnClose);
        socket2.on("data", socketOnData);
        socket2.on("end", socketOnEnd);
        socket2.on("error", socketOnError);
        this._readyState = _WebSocket.OPEN;
        this.emit("open");
      }
      /**
       * Emit the `'close'` event.
       *
       * @private
       */
      emitClose() {
        if (!this._socket) {
          this._readyState = _WebSocket.CLOSED;
          this.emit("close", this._closeCode, this._closeMessage);
          return;
        }
        if (this._extensions[PerMessageDeflate2.extensionName]) {
          this._extensions[PerMessageDeflate2.extensionName].cleanup();
        }
        this._receiver.removeAllListeners();
        this._readyState = _WebSocket.CLOSED;
        this.emit("close", this._closeCode, this._closeMessage);
      }
      /**
       * Start a closing handshake.
       *
       *          +----------+   +-----------+   +----------+
       *     - - -|ws.close()|-->|close frame|-->|ws.close()|- - -
       *    |     +----------+   +-----------+   +----------+     |
       *          +----------+   +-----------+         |
       * CLOSING  |ws.close()|<--|close frame|<--+-----+       CLOSING
       *          +----------+   +-----------+   |
       *    |           |                        |   +---+        |
       *                +------------------------+-->|fin| - - - -
       *    |         +---+                      |   +---+
       *     - - - - -|fin|<---------------------+
       *              +---+
       *
       * @param {Number} [code] Status code explaining why the connection is closing
       * @param {(String|Buffer)} [data] The reason why the connection is
       *     closing
       * @public
       */
      close(code, data) {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this.readyState === _WebSocket.CLOSING) {
          if (this._closeFrameSent && (this._closeFrameReceived || this._receiver._writableState.errorEmitted)) {
            this._socket.end();
          }
          return;
        }
        this._sender.close(code, data, !this._isServer, (err) => {
          if (err) return;
          this._closeFrameSent = true;
          if (this._closeFrameReceived || this._receiver._writableState.errorEmitted) {
            this._socket.end();
          }
        });
        this._readyState = _WebSocket.CLOSING;
        setCloseTimer(this);
      }
      /**
       * Pause the socket.
       *
       * @public
       */
      pause() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = true;
        this._socket.pause();
      }
      /**
       * Send a ping.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the ping is sent
       * @public
       */
      ping(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0) mask = !this._isServer;
        this._sender.ping(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Send a pong.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the pong is sent
       * @public
       */
      pong(data, mask, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask = void 0;
        } else if (typeof mask === "function") {
          cb = mask;
          mask = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask === void 0) mask = !this._isServer;
        this._sender.pong(data || EMPTY_BUFFER, mask, cb);
      }
      /**
       * Resume the socket.
       *
       * @public
       */
      resume() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = false;
        if (!this._receiver._writableState.needDrain) this._socket.resume();
      }
      /**
       * Send a data message.
       *
       * @param {*} data The message to send
       * @param {Object} [options] Options object
       * @param {Boolean} [options.binary] Specifies whether `data` is binary or
       *     text
       * @param {Boolean} [options.compress] Specifies whether or not to compress
       *     `data`
       * @param {Boolean} [options.fin=true] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when data is written out
       * @public
       */
      send(data, options, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        const opts = {
          binary: typeof data !== "string",
          mask: !this._isServer,
          compress: true,
          fin: true,
          ...options
        };
        if (!this._extensions[PerMessageDeflate2.extensionName]) {
          opts.compress = false;
        }
        this._sender.send(data || EMPTY_BUFFER, opts, cb);
      }
      /**
       * Forcibly close the connection.
       *
       * @public
       */
      terminate() {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this._socket) {
          this._readyState = _WebSocket.CLOSING;
          this._socket.destroy();
        }
      }
    };
    Object.defineProperty(WebSocket2, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket2.prototype, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket2, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket2.prototype, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket2, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket2.prototype, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket2, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    Object.defineProperty(WebSocket2.prototype, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    [
      "binaryType",
      "bufferedAmount",
      "extensions",
      "isPaused",
      "protocol",
      "readyState",
      "url"
    ].forEach((property) => {
      Object.defineProperty(WebSocket2.prototype, property, { enumerable: true });
    });
    ["open", "error", "close", "message"].forEach((method) => {
      Object.defineProperty(WebSocket2.prototype, `on${method}`, {
        enumerable: true,
        get() {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) return listener[kListener];
          }
          return null;
        },
        set(handler) {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) {
              this.removeListener(method, listener);
              break;
            }
          }
          if (typeof handler !== "function") return;
          this.addEventListener(method, handler, {
            [kForOnEventAttribute]: true
          });
        }
      });
    });
    WebSocket2.prototype.addEventListener = addEventListener;
    WebSocket2.prototype.removeEventListener = removeEventListener;
    module2.exports = WebSocket2;
    function initAsClient(websocket, address, protocols, options) {
      const opts = {
        allowSynchronousEvents: true,
        autoPong: true,
        closeTimeout: CLOSE_TIMEOUT,
        protocolVersion: protocolVersions[1],
        maxBufferedChunks: 256 * 1024,
        maxFragments: 16 * 1024,
        maxPayload: 100 * 1024 * 1024,
        maxPendingAutoPongs: 60,
        skipUTF8Validation: false,
        perMessageDeflate: true,
        followRedirects: false,
        maxRedirects: 10,
        ...options,
        socketPath: void 0,
        hostname: void 0,
        protocol: void 0,
        protocols: void 0,
        timeout: void 0,
        method: "GET",
        host: void 0,
        path: void 0,
        port: void 0
      };
      if (!protocolVersions.includes(opts.protocolVersion)) {
        throw new RangeError(
          `Unsupported protocol version: ${opts.protocolVersion} (supported versions: ${protocolVersions.join(", ")})`
        );
      }
      let parsedUrl;
      if (address instanceof URL2) {
        parsedUrl = address;
      } else {
        try {
          parsedUrl = new URL2(address);
        } catch {
          throw new SyntaxError(`Invalid URL: ${address}`);
        }
      }
      if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
        parsedUrl = new URL2(parsedUrl);
        parsedUrl.protocol = parsedUrl.protocol === "http:" ? "ws:" : "wss:";
      }
      websocket._url = parsedUrl.href;
      const isSecure = parsedUrl.protocol === "wss:";
      const isIpcUrl = parsedUrl.protocol === "ws+unix:";
      let invalidUrlMessage;
      if (parsedUrl.protocol !== "ws:" && !isSecure && !isIpcUrl) {
        invalidUrlMessage = `The URL's protocol must be one of "ws:", "wss:", "http:", "https:", or "ws+unix:"`;
      } else if (isIpcUrl && !parsedUrl.pathname) {
        invalidUrlMessage = "The URL's pathname is empty";
      } else if (parsedUrl.hash) {
        invalidUrlMessage = "The URL contains a fragment identifier";
      }
      if (invalidUrlMessage) {
        const err = new SyntaxError(invalidUrlMessage);
        if (websocket._redirects === 0) {
          throw err;
        } else {
          emitErrorAndClose(websocket, err);
          return;
        }
      }
      const defaultPort = isSecure ? 443 : 80;
      const key = randomBytes2(16).toString("base64");
      const request2 = isSecure ? https.request : http.request;
      const protocolSet = /* @__PURE__ */ new Set();
      let perMessageDeflate;
      opts.createConnection = opts.createConnection || (isSecure ? tlsConnect : netConnect);
      opts.defaultPort = opts.defaultPort || defaultPort;
      opts.port = parsedUrl.port || defaultPort;
      opts.host = parsedUrl.hostname.startsWith("[") ? parsedUrl.hostname.slice(1, -1) : parsedUrl.hostname;
      opts.headers = {
        ...opts.headers,
        "Sec-WebSocket-Version": opts.protocolVersion,
        "Sec-WebSocket-Key": key,
        Connection: "Upgrade",
        Upgrade: "websocket"
      };
      opts.path = parsedUrl.pathname + parsedUrl.search;
      opts.timeout = opts.handshakeTimeout;
      if (opts.perMessageDeflate) {
        perMessageDeflate = new PerMessageDeflate2({
          ...opts.perMessageDeflate,
          isServer: false,
          maxPayload: opts.maxPayload
        });
        opts.headers["Sec-WebSocket-Extensions"] = format({
          [PerMessageDeflate2.extensionName]: perMessageDeflate.offer()
        });
      }
      if (protocols.length) {
        for (const protocol of protocols) {
          if (typeof protocol !== "string" || !subprotocolRegex.test(protocol) || protocolSet.has(protocol)) {
            throw new SyntaxError(
              "An invalid or duplicated subprotocol was specified"
            );
          }
          protocolSet.add(protocol);
        }
        opts.headers["Sec-WebSocket-Protocol"] = protocols.join(",");
      }
      if (opts.origin) {
        if (opts.protocolVersion < 13) {
          opts.headers["Sec-WebSocket-Origin"] = opts.origin;
        } else {
          opts.headers.Origin = opts.origin;
        }
      }
      if (parsedUrl.username || parsedUrl.password) {
        const username = querystring.unescape(parsedUrl.username);
        const password = querystring.unescape(parsedUrl.password);
        opts.auth = `${username}:${password}`;
      }
      if (isIpcUrl) {
        const i = opts.path.indexOf(":");
        if (i === -1) {
          opts.socketPath = opts.path;
          opts.path = "";
        } else {
          opts.socketPath = opts.path.slice(0, i);
          opts.path = opts.path.slice(i + 1);
        }
      }
      let req;
      if (opts.followRedirects) {
        if (websocket._redirects === 0) {
          websocket._originalIpc = isIpcUrl;
          websocket._originalSecure = isSecure;
          websocket._originalHostOrSocketPath = isIpcUrl ? opts.socketPath : parsedUrl.host;
          const headers = options && options.headers;
          options = { ...options, headers: {} };
          if (headers) {
            for (const [key2, value] of Object.entries(headers)) {
              options.headers[key2.toLowerCase()] = value;
            }
          }
        } else if (websocket.listenerCount("redirect") === 0) {
          const isSameHost = isIpcUrl ? websocket._originalIpc ? opts.socketPath === websocket._originalHostOrSocketPath : false : websocket._originalIpc ? false : parsedUrl.host === websocket._originalHostOrSocketPath;
          if (!isSameHost || websocket._originalSecure && !isSecure) {
            delete opts.headers.authorization;
            delete opts.headers.cookie;
            if (!isSameHost) delete opts.headers.host;
            opts.auth = void 0;
          }
        }
        if (opts.auth && !options.headers.authorization) {
          options.headers.authorization = "Basic " + Buffer.from(opts.auth).toString("base64");
        }
        try {
          req = websocket._req = request2(opts);
        } catch (err) {
          if (websocket._redirects === 0) throw err;
          emitErrorAndClose(websocket, err);
          return;
        }
        if (websocket._redirects) {
          websocket.emit("redirect", websocket.url, req);
        }
      } else {
        req = websocket._req = request2(opts);
      }
      if (opts.timeout) {
        req.on("timeout", () => {
          abortHandshake(websocket, req, "Opening handshake has timed out");
        });
      }
      req.on("error", (err) => {
        if (req === null || req[kAborted]) return;
        req = websocket._req = null;
        emitErrorAndClose(websocket, err);
      });
      req.on("response", (res) => {
        const location = res.headers.location;
        const statusCode = res.statusCode;
        if (location && opts.followRedirects && statusCode >= 300 && statusCode < 400) {
          if (++websocket._redirects > opts.maxRedirects) {
            abortHandshake(websocket, req, "Maximum redirects exceeded");
            return;
          }
          req.abort();
          let addr;
          try {
            addr = new URL2(location, address);
          } catch (e) {
            const err = new SyntaxError(`Invalid URL: ${location}`);
            emitErrorAndClose(websocket, err);
            return;
          }
          initAsClient(websocket, addr, protocols, options);
        } else if (!websocket.emit("unexpected-response", req, res)) {
          abortHandshake(
            websocket,
            req,
            `Unexpected server response: ${res.statusCode}`
          );
        }
      });
      req.on("upgrade", (res, socket2, head) => {
        websocket.emit("upgrade", res);
        if (websocket.readyState !== WebSocket2.CONNECTING) return;
        req = websocket._req = null;
        const upgrade = res.headers.upgrade;
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          abortHandshake(websocket, socket2, "Invalid Upgrade header");
          return;
        }
        const digest = createHash2("sha1").update(key + GUID).digest("base64");
        if (res.headers["sec-websocket-accept"] !== digest) {
          abortHandshake(websocket, socket2, "Invalid Sec-WebSocket-Accept header");
          return;
        }
        const serverProt = res.headers["sec-websocket-protocol"];
        let protError;
        if (serverProt !== void 0) {
          if (!protocolSet.size) {
            protError = "Server sent a subprotocol but none was requested";
          } else if (!protocolSet.has(serverProt)) {
            protError = "Server sent an invalid subprotocol";
          }
        } else if (protocolSet.size) {
          protError = "Server sent no subprotocol";
        }
        if (protError) {
          abortHandshake(websocket, socket2, protError);
          return;
        }
        if (serverProt) websocket._protocol = serverProt;
        const secWebSocketExtensions = res.headers["sec-websocket-extensions"];
        if (secWebSocketExtensions !== void 0) {
          if (!perMessageDeflate) {
            const message = "Server sent a Sec-WebSocket-Extensions header but no extension was requested";
            abortHandshake(websocket, socket2, message);
            return;
          }
          let extensions;
          try {
            extensions = parse2(secWebSocketExtensions);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket2, message);
            return;
          }
          const extensionNames = Object.keys(extensions);
          if (extensionNames.length !== 1 || extensionNames[0] !== PerMessageDeflate2.extensionName) {
            const message = "Server indicated an extension that was not requested";
            abortHandshake(websocket, socket2, message);
            return;
          }
          try {
            perMessageDeflate.accept(extensions[PerMessageDeflate2.extensionName]);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket2, message);
            return;
          }
          websocket._extensions[PerMessageDeflate2.extensionName] = perMessageDeflate;
        }
        websocket.setSocket(socket2, head, {
          allowSynchronousEvents: opts.allowSynchronousEvents,
          generateMask: opts.generateMask,
          maxBufferedChunks: opts.maxBufferedChunks,
          maxFragments: opts.maxFragments,
          maxPayload: opts.maxPayload,
          skipUTF8Validation: opts.skipUTF8Validation
        });
      });
      if (opts.finishRequest) {
        opts.finishRequest(req, websocket);
      } else {
        req.end();
      }
      return opts;
    }
    function emitErrorAndClose(websocket, err) {
      websocket._readyState = WebSocket2.CLOSING;
      websocket._errorEmitted = true;
      websocket.emit("error", err);
      websocket.emitClose();
    }
    function netConnect(options) {
      options.path = options.socketPath;
      return net.connect(options);
    }
    function tlsConnect(options) {
      options.path = void 0;
      if (!options.servername && options.servername !== "") {
        options.servername = net.isIP(options.host) ? "" : options.host;
      }
      return tls.connect(options);
    }
    function abortHandshake(websocket, stream, message) {
      websocket._readyState = WebSocket2.CLOSING;
      const err = new Error(message);
      Error.captureStackTrace(err, abortHandshake);
      if (stream.setHeader) {
        stream[kAborted] = true;
        stream.abort();
        if (stream.socket && !stream.socket.destroyed) {
          stream.socket.destroy();
        }
        process.nextTick(emitErrorAndClose, websocket, err);
      } else {
        stream.destroy(err);
        stream.once("error", websocket.emit.bind(websocket, "error"));
        stream.once("close", websocket.emitClose.bind(websocket));
      }
    }
    function sendAfterClose(websocket, data, cb) {
      if (data) {
        const length = isBlob(data) ? data.size : toBuffer(data).length;
        if (websocket._socket) websocket._sender._bufferedBytes += length;
        else websocket._bufferedAmount += length;
      }
      if (cb) {
        const err = new Error(
          `WebSocket is not open: readyState ${websocket.readyState} (${readyStates[websocket.readyState]})`
        );
        process.nextTick(cb, err);
      }
    }
    function receiverOnConclude(code, reason) {
      const websocket = this[kWebSocket];
      websocket._closeFrameReceived = true;
      websocket._closeCode = code;
      if (reason.length === 0) {
        websocket._closeMessage = EMPTY_BUFFER;
      } else {
        websocket._closeMessage = Buffer.allocUnsafeSlow(reason.length);
        websocket._closeMessage.set(reason);
      }
      if (websocket._socket[kWebSocket] === void 0) return;
      websocket._socket.removeListener("data", socketOnData);
      process.nextTick(resume2, websocket._socket);
      if (code === 1005) websocket.close();
      else websocket.close(code, reason);
    }
    function receiverOnDrain() {
      const websocket = this[kWebSocket];
      if (!websocket.isPaused) websocket._socket.resume();
    }
    function receiverOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket._socket[kWebSocket] !== void 0) {
        websocket._socket.removeListener("data", socketOnData);
        process.nextTick(resume2, websocket._socket);
        websocket.close(err[kStatusCode]);
      }
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function receiverOnFinish() {
      this[kWebSocket].emitClose();
    }
    function receiverOnMessage(data, isBinary) {
      this[kWebSocket].emit("message", data, isBinary);
    }
    function receiverOnPing(data) {
      const websocket = this[kWebSocket];
      if (websocket._autoPong && websocket.readyState === WebSocket2.OPEN) {
        if (websocket._maxPendingAutoPongs > 0 && websocket._pendingAutoPongs >= websocket._maxPendingAutoPongs) {
          websocket.terminate();
        } else {
          websocket._pendingAutoPongs++;
          websocket.pong(data, !this._isServer, websocket._autoPongComplete);
        }
      }
      websocket.emit("ping", data);
    }
    function autoPongComplete(websocket) {
      websocket._pendingAutoPongs--;
    }
    function receiverOnPong(data) {
      this[kWebSocket].emit("pong", data);
    }
    function resume2(stream) {
      stream.resume();
    }
    function senderOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket.readyState === WebSocket2.CLOSED) return;
      if (websocket.readyState === WebSocket2.OPEN) {
        websocket._readyState = WebSocket2.CLOSING;
        setCloseTimer(websocket);
      }
      this._socket.end();
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function setCloseTimer(websocket) {
      websocket._closeTimer = setTimeout(
        websocket._socket.destroy.bind(websocket._socket),
        websocket._closeTimeout
      );
    }
    function socketOnClose() {
      const websocket = this[kWebSocket];
      this.removeListener("close", socketOnClose);
      this.removeListener("data", socketOnData);
      this.removeListener("end", socketOnEnd);
      websocket._readyState = WebSocket2.CLOSING;
      if (!this._readableState.endEmitted && !websocket._closeFrameReceived && !websocket._receiver._writableState.errorEmitted && this._readableState.length !== 0) {
        const chunk = this.read(this._readableState.length);
        websocket._receiver.write(chunk);
      }
      websocket._receiver.end();
      this[kWebSocket] = void 0;
      clearTimeout(websocket._closeTimer);
      if (websocket._receiver._writableState.finished || websocket._receiver._writableState.errorEmitted) {
        websocket.emitClose();
      } else {
        websocket._receiver.on("error", receiverOnFinish);
        websocket._receiver.on("finish", receiverOnFinish);
      }
    }
    function socketOnData(chunk) {
      if (!this[kWebSocket]._receiver.write(chunk)) {
        this.pause();
      }
    }
    function socketOnEnd() {
      const websocket = this[kWebSocket];
      websocket._readyState = WebSocket2.CLOSING;
      websocket._receiver.end();
      this.end();
    }
    function socketOnError() {
      const websocket = this[kWebSocket];
      this.removeListener("error", socketOnError);
      this.on("error", NOOP);
      if (websocket) {
        websocket._readyState = WebSocket2.CLOSING;
        this.destroy();
      }
    }
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/stream.js
var require_stream = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/stream.js"(exports2, module2) {
    "use strict";
    var WebSocket2 = require_websocket();
    var { Duplex } = require("stream");
    function emitClose(stream) {
      stream.emit("close");
    }
    function duplexOnEnd() {
      if (!this.destroyed && this._writableState.finished) {
        this.destroy();
      }
    }
    function duplexOnError(err) {
      this.removeListener("error", duplexOnError);
      this.destroy();
      if (this.listenerCount("error") === 0) {
        this.emit("error", err);
      }
    }
    function createWebSocketStream2(ws, options) {
      let terminateOnDestroy = true;
      const duplex = new Duplex({
        ...options,
        autoDestroy: false,
        emitClose: false,
        objectMode: false,
        writableObjectMode: false
      });
      ws.on("message", function message(msg, isBinary) {
        const data = !isBinary && duplex._readableState.objectMode ? msg.toString() : msg;
        if (!duplex.push(data)) ws.pause();
      });
      ws.once("error", function error2(err) {
        if (duplex.destroyed) return;
        terminateOnDestroy = false;
        duplex.destroy(err);
      });
      ws.once("close", function close() {
        if (duplex.destroyed) return;
        duplex.push(null);
      });
      duplex._destroy = function(err, callback) {
        if (ws.readyState === ws.CLOSED) {
          callback(err);
          process.nextTick(emitClose, duplex);
          return;
        }
        let called = false;
        ws.once("error", function error2(err2) {
          called = true;
          callback(err2);
        });
        ws.once("close", function close() {
          if (!called) callback(err);
          process.nextTick(emitClose, duplex);
        });
        if (terminateOnDestroy) ws.terminate();
      };
      duplex._final = function(callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open2() {
            duplex._final(callback);
          });
          return;
        }
        if (ws._socket === null) return;
        if (ws._socket._writableState.finished) {
          callback();
          if (duplex._readableState.endEmitted) duplex.destroy();
        } else {
          ws._socket.once("finish", function finish() {
            callback();
          });
          ws.close();
        }
      };
      duplex._read = function() {
        if (ws.isPaused) ws.resume();
      };
      duplex._write = function(chunk, encoding, callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open2() {
            duplex._write(chunk, encoding, callback);
          });
          return;
        }
        ws.send(chunk, callback);
      };
      duplex.on("end", duplexOnEnd);
      duplex.on("error", duplexOnError);
      return duplex;
    }
    module2.exports = createWebSocketStream2;
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/subprotocol.js
var require_subprotocol = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/subprotocol.js"(exports2, module2) {
    "use strict";
    var { tokenChars } = require_validation();
    function parse2(header) {
      const protocols = /* @__PURE__ */ new Set();
      let start = -1;
      let end = -1;
      let i = 0;
      for (i; i < header.length; i++) {
        const code = header.charCodeAt(i);
        if (end === -1 && tokenChars[code] === 1) {
          if (start === -1) start = i;
        } else if (i !== 0 && (code === 32 || code === 9)) {
          if (end === -1 && start !== -1) end = i;
        } else if (code === 44) {
          if (start === -1) {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
          if (end === -1) end = i;
          const protocol2 = header.slice(start, end);
          if (protocols.has(protocol2)) {
            throw new SyntaxError(`The "${protocol2}" subprotocol is duplicated`);
          }
          protocols.add(protocol2);
          start = end = -1;
        } else {
          throw new SyntaxError(`Unexpected character at index ${i}`);
        }
      }
      if (start === -1 || end !== -1) {
        throw new SyntaxError("Unexpected end of input");
      }
      const protocol = header.slice(start, i);
      if (protocols.has(protocol)) {
        throw new SyntaxError(`The "${protocol}" subprotocol is duplicated`);
      }
      protocols.add(protocol);
      return protocols;
    }
    module2.exports = { parse: parse2 };
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/websocket-server.js
var require_websocket_server = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/lib/websocket-server.js"(exports2, module2) {
    "use strict";
    var EventEmitter = require("events");
    var http = require("http");
    var { Duplex } = require("stream");
    var { createHash: createHash2 } = require("crypto");
    var extension2 = require_extension();
    var PerMessageDeflate2 = require_permessage_deflate();
    var subprotocol2 = require_subprotocol();
    var WebSocket2 = require_websocket();
    var { CLOSE_TIMEOUT, GUID, kWebSocket } = require_constants();
    var keyRegex = /^[+/0-9A-Za-z]{22}==$/;
    var RUNNING = 0;
    var CLOSING = 1;
    var CLOSED = 2;
    var WebSocketServer2 = class extends EventEmitter {
      /**
       * Create a `WebSocketServer` instance.
       *
       * @param {Object} options Configuration options
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Boolean} [options.autoPong=true] Specifies whether or not to
       *     automatically send a pong in response to a ping
       * @param {Number} [options.backlog=511] The maximum length of the queue of
       *     pending connections
       * @param {Boolean} [options.clientTracking=true] Specifies whether or not to
       *     track clients
       * @param {Number} [options.closeTimeout=30000] Duration in milliseconds to
       *     wait for the closing handshake to finish after `websocket.close()` is
       *     called
       * @param {Function} [options.handleProtocols] A hook to handle protocols
       * @param {String} [options.host] The hostname where to bind the server
       * @param {Number} [options.maxBufferedChunks=262144] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=16384] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=104857600] The maximum allowed message
       *     size
       * @param {Number} [options.maxPendingAutoPongs=60] The maximum number of
       *     pending automatic pongs
       * @param {Boolean} [options.noServer=false] Enable no server mode
       * @param {String} [options.path] Accept only connections matching this path
       * @param {(Boolean|Object)} [options.perMessageDeflate=false] Enable/disable
       *     permessage-deflate
       * @param {Number} [options.port] The port where to bind the server
       * @param {(http.Server|https.Server)} [options.server] A pre-created HTTP/S
       *     server to use
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @param {Function} [options.verifyClient] A hook to reject connections
       * @param {Function} [options.WebSocket=WebSocket] Specifies the `WebSocket`
       *     class to use. It must be the `WebSocket` class or class that extends it
       * @param {Function} [callback] A listener for the `listening` event
       */
      constructor(options, callback) {
        super();
        options = {
          allowSynchronousEvents: true,
          autoPong: true,
          maxBufferedChunks: 256 * 1024,
          maxFragments: 16 * 1024,
          maxPayload: 100 * 1024 * 1024,
          maxPendingAutoPongs: 60,
          skipUTF8Validation: false,
          perMessageDeflate: false,
          handleProtocols: null,
          clientTracking: true,
          closeTimeout: CLOSE_TIMEOUT,
          verifyClient: null,
          noServer: false,
          backlog: null,
          // use default (511 as implemented in net.js)
          server: null,
          host: null,
          path: null,
          port: null,
          WebSocket: WebSocket2,
          ...options
        };
        if (options.port == null && !options.server && !options.noServer || options.port != null && (options.server || options.noServer) || options.server && options.noServer) {
          throw new TypeError(
            'One and only one of the "port", "server", or "noServer" options must be specified'
          );
        }
        if (options.port != null) {
          this._server = http.createServer((req, res) => {
            const body = http.STATUS_CODES[426];
            res.writeHead(426, {
              "Content-Length": body.length,
              "Content-Type": "text/plain"
            });
            res.end(body);
          });
          this._server.listen(
            options.port,
            options.host,
            options.backlog,
            callback
          );
        } else if (options.server) {
          this._server = options.server;
        }
        if (this._server) {
          const emitConnection = this.emit.bind(this, "connection");
          this._removeListeners = addListeners(this._server, {
            listening: this.emit.bind(this, "listening"),
            error: this.emit.bind(this, "error"),
            upgrade: (req, socket2, head) => {
              this.handleUpgrade(req, socket2, head, emitConnection);
            }
          });
        }
        if (options.perMessageDeflate === true) options.perMessageDeflate = {};
        if (options.clientTracking) {
          this.clients = /* @__PURE__ */ new Set();
          this._shouldEmitClose = false;
        }
        this.options = options;
        this._state = RUNNING;
      }
      /**
       * Returns the bound address, the address family name, and port of the server
       * as reported by the operating system if listening on an IP socket.
       * If the server is listening on a pipe or UNIX domain socket, the name is
       * returned as a string.
       *
       * @return {(Object|String|null)} The address of the server
       * @public
       */
      address() {
        if (this.options.noServer) {
          throw new Error('The server is operating in "noServer" mode');
        }
        if (!this._server) return null;
        return this._server.address();
      }
      /**
       * Stop the server from accepting new connections and emit the `'close'` event
       * when all existing connections are closed.
       *
       * @param {Function} [cb] A one-time listener for the `'close'` event
       * @public
       */
      close(cb) {
        if (this._state === CLOSED) {
          if (cb) {
            this.once("close", () => {
              cb(new Error("The server is not running"));
            });
          }
          process.nextTick(emitClose, this);
          return;
        }
        if (cb) this.once("close", cb);
        if (this._state === CLOSING) return;
        this._state = CLOSING;
        if (this.options.noServer || this.options.server) {
          if (this._server) {
            this._removeListeners();
            this._removeListeners = this._server = null;
          }
          if (this.clients) {
            if (!this.clients.size) {
              process.nextTick(emitClose, this);
            } else {
              this._shouldEmitClose = true;
            }
          } else {
            process.nextTick(emitClose, this);
          }
        } else {
          const server = this._server;
          this._removeListeners();
          this._removeListeners = this._server = null;
          server.close(() => {
            emitClose(this);
          });
        }
      }
      /**
       * See if a given request should be handled by this server instance.
       *
       * @param {http.IncomingMessage} req Request object to inspect
       * @return {Boolean} `true` if the request is valid, else `false`
       * @public
       */
      shouldHandle(req) {
        if (this.options.path) {
          const index = req.url.indexOf("?");
          const pathname = index !== -1 ? req.url.slice(0, index) : req.url;
          if (pathname !== this.options.path) return false;
        }
        return true;
      }
      /**
       * Handle a HTTP Upgrade request.
       *
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @public
       */
      handleUpgrade(req, socket2, head, cb) {
        socket2.on("error", socketOnError);
        const key = req.headers["sec-websocket-key"];
        const upgrade = req.headers.upgrade;
        const version2 = req.headers["sec-websocket-version"];
        if (req.method !== "GET") {
          const message = "Invalid HTTP method";
          abortHandshakeOrEmitwsClientError(this, req, socket2, 405, message);
          return;
        }
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          const message = "Invalid Upgrade header";
          abortHandshakeOrEmitwsClientError(this, req, socket2, 400, message);
          return;
        }
        if (key === void 0 || !keyRegex.test(key)) {
          const message = "Missing or invalid Sec-WebSocket-Key header";
          abortHandshakeOrEmitwsClientError(this, req, socket2, 400, message);
          return;
        }
        if (version2 !== "13" && version2 !== "8") {
          const message = "Missing or invalid Sec-WebSocket-Version header";
          abortHandshakeOrEmitwsClientError(this, req, socket2, 400, message, {
            "Sec-WebSocket-Version": "13, 8"
          });
          return;
        }
        if (!this.shouldHandle(req)) {
          abortHandshake(socket2, 400);
          return;
        }
        const secWebSocketProtocol = req.headers["sec-websocket-protocol"];
        let protocols = /* @__PURE__ */ new Set();
        if (secWebSocketProtocol !== void 0) {
          try {
            protocols = subprotocol2.parse(secWebSocketProtocol);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Protocol header";
            abortHandshakeOrEmitwsClientError(this, req, socket2, 400, message);
            return;
          }
        }
        const secWebSocketExtensions = req.headers["sec-websocket-extensions"];
        const extensions = {};
        if (this.options.perMessageDeflate && secWebSocketExtensions !== void 0) {
          const perMessageDeflate = new PerMessageDeflate2({
            ...this.options.perMessageDeflate,
            isServer: true,
            maxPayload: this.options.maxPayload
          });
          try {
            const offers = extension2.parse(secWebSocketExtensions);
            if (offers[PerMessageDeflate2.extensionName]) {
              perMessageDeflate.accept(offers[PerMessageDeflate2.extensionName]);
              extensions[PerMessageDeflate2.extensionName] = perMessageDeflate;
            }
          } catch (err) {
            const message = "Invalid or unacceptable Sec-WebSocket-Extensions header";
            abortHandshakeOrEmitwsClientError(this, req, socket2, 400, message);
            return;
          }
        }
        if (this.options.verifyClient) {
          const info = {
            origin: req.headers[`${version2 === "8" ? "sec-websocket-origin" : "origin"}`],
            secure: !!(req.socket.authorized || req.socket.encrypted),
            req
          };
          if (this.options.verifyClient.length === 2) {
            this.options.verifyClient(info, (verified, code, message, headers) => {
              if (!verified) {
                return abortHandshake(socket2, code || 401, message, headers);
              }
              this.completeUpgrade(
                extensions,
                key,
                protocols,
                req,
                socket2,
                head,
                cb
              );
            });
            return;
          }
          if (!this.options.verifyClient(info)) return abortHandshake(socket2, 401);
        }
        this.completeUpgrade(extensions, key, protocols, req, socket2, head, cb);
      }
      /**
       * Upgrade the connection to WebSocket.
       *
       * @param {Object} extensions The accepted extensions
       * @param {String} key The value of the `Sec-WebSocket-Key` header
       * @param {Set} protocols The subprotocols
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @throws {Error} If called more than once with the same socket
       * @private
       */
      completeUpgrade(extensions, key, protocols, req, socket2, head, cb) {
        if (!socket2.readable || !socket2.writable) return socket2.destroy();
        if (socket2[kWebSocket]) {
          throw new Error(
            "server.handleUpgrade() was called more than once with the same socket, possibly due to a misconfiguration"
          );
        }
        if (this._state > RUNNING) return abortHandshake(socket2, 503);
        const digest = createHash2("sha1").update(key + GUID).digest("base64");
        const headers = [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${digest}`
        ];
        const ws = new this.options.WebSocket(null, void 0, this.options);
        if (protocols.size) {
          const protocol = this.options.handleProtocols ? this.options.handleProtocols(protocols, req) : protocols.values().next().value;
          if (protocol) {
            headers.push(`Sec-WebSocket-Protocol: ${protocol}`);
            ws._protocol = protocol;
          }
        }
        if (extensions[PerMessageDeflate2.extensionName]) {
          const params = extensions[PerMessageDeflate2.extensionName].params;
          const value = extension2.format({
            [PerMessageDeflate2.extensionName]: [params]
          });
          headers.push(`Sec-WebSocket-Extensions: ${value}`);
          ws._extensions = extensions;
        }
        this.emit("headers", headers, req);
        socket2.write(headers.concat("\r\n").join("\r\n"));
        socket2.removeListener("error", socketOnError);
        ws.setSocket(socket2, head, {
          allowSynchronousEvents: this.options.allowSynchronousEvents,
          maxBufferedChunks: this.options.maxBufferedChunks,
          maxFragments: this.options.maxFragments,
          maxPayload: this.options.maxPayload,
          skipUTF8Validation: this.options.skipUTF8Validation
        });
        if (this.clients) {
          this.clients.add(ws);
          ws.on("close", () => {
            this.clients.delete(ws);
            if (this._shouldEmitClose && !this.clients.size) {
              process.nextTick(emitClose, this);
            }
          });
        }
        cb(ws, req);
      }
    };
    module2.exports = WebSocketServer2;
    function addListeners(server, map) {
      for (const event2 of Object.keys(map)) server.on(event2, map[event2]);
      return function removeListeners() {
        for (const event2 of Object.keys(map)) {
          server.removeListener(event2, map[event2]);
        }
      };
    }
    function emitClose(server) {
      server._state = CLOSED;
      server.emit("close");
    }
    function socketOnError() {
      this.destroy();
    }
    function abortHandshake(socket2, code, message, headers) {
      message = message || http.STATUS_CODES[code];
      headers = {
        Connection: "close",
        "Content-Type": "text/html",
        "Content-Length": Buffer.byteLength(message),
        ...headers
      };
      socket2.once("finish", socket2.destroy);
      socket2.end(
        `HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r
` + Object.keys(headers).map((h) => `${h}: ${headers[h]}`).join("\r\n") + "\r\n\r\n" + message
      );
    }
    function abortHandshakeOrEmitwsClientError(server, req, socket2, code, message, headers) {
      if (server.listenerCount("wsClientError")) {
        const err = new Error(message);
        Error.captureStackTrace(err, abortHandshakeOrEmitwsClientError);
        server.emit("wsClientError", err, socket2, req);
      } else {
        abortHandshake(socket2, code, message, headers);
      }
    }
  }
});

// ../../../../../.local/share/pnpm/store/v11/links/@/tweetnacl/1.0.3/b5956b3660235204293aa911253b3752eaf8f8efa01abe1a04a59d427bc93eb7/node_modules/tweetnacl/nacl-fast.js
var require_nacl_fast = __commonJS({
  "../../../../../.local/share/pnpm/store/v11/links/@/tweetnacl/1.0.3/b5956b3660235204293aa911253b3752eaf8f8efa01abe1a04a59d427bc93eb7/node_modules/tweetnacl/nacl-fast.js"(exports2, module2) {
    (function(nacl5) {
      "use strict";
      var gf = function(init2) {
        var i, r = new Float64Array(16);
        if (init2) for (i = 0; i < init2.length; i++) r[i] = init2[i];
        return r;
      };
      var randombytes = function() {
        throw new Error("no PRNG");
      };
      var _0 = new Uint8Array(16);
      var _9 = new Uint8Array(32);
      _9[0] = 9;
      var gf0 = gf(), gf1 = gf([1]), _121665 = gf([56129, 1]), D = gf([30883, 4953, 19914, 30187, 55467, 16705, 2637, 112, 59544, 30585, 16505, 36039, 65139, 11119, 27886, 20995]), D2 = gf([61785, 9906, 39828, 60374, 45398, 33411, 5274, 224, 53552, 61171, 33010, 6542, 64743, 22239, 55772, 9222]), X = gf([54554, 36645, 11616, 51542, 42930, 38181, 51040, 26924, 56412, 64982, 57905, 49316, 21502, 52590, 14035, 8553]), Y = gf([26200, 26214, 26214, 26214, 26214, 26214, 26214, 26214, 26214, 26214, 26214, 26214, 26214, 26214, 26214, 26214]), I = gf([41136, 18958, 6951, 50414, 58488, 44335, 6150, 12099, 55207, 15867, 153, 11085, 57099, 20417, 9344, 11139]);
      function ts64(x, i, h, l) {
        x[i] = h >> 24 & 255;
        x[i + 1] = h >> 16 & 255;
        x[i + 2] = h >> 8 & 255;
        x[i + 3] = h & 255;
        x[i + 4] = l >> 24 & 255;
        x[i + 5] = l >> 16 & 255;
        x[i + 6] = l >> 8 & 255;
        x[i + 7] = l & 255;
      }
      function vn(x, xi, y, yi, n) {
        var i, d = 0;
        for (i = 0; i < n; i++) d |= x[xi + i] ^ y[yi + i];
        return (1 & d - 1 >>> 8) - 1;
      }
      function crypto_verify_16(x, xi, y, yi) {
        return vn(x, xi, y, yi, 16);
      }
      function crypto_verify_32(x, xi, y, yi) {
        return vn(x, xi, y, yi, 32);
      }
      function core_salsa20(o, p, k, c2) {
        var j0 = c2[0] & 255 | (c2[1] & 255) << 8 | (c2[2] & 255) << 16 | (c2[3] & 255) << 24, j1 = k[0] & 255 | (k[1] & 255) << 8 | (k[2] & 255) << 16 | (k[3] & 255) << 24, j2 = k[4] & 255 | (k[5] & 255) << 8 | (k[6] & 255) << 16 | (k[7] & 255) << 24, j3 = k[8] & 255 | (k[9] & 255) << 8 | (k[10] & 255) << 16 | (k[11] & 255) << 24, j4 = k[12] & 255 | (k[13] & 255) << 8 | (k[14] & 255) << 16 | (k[15] & 255) << 24, j5 = c2[4] & 255 | (c2[5] & 255) << 8 | (c2[6] & 255) << 16 | (c2[7] & 255) << 24, j6 = p[0] & 255 | (p[1] & 255) << 8 | (p[2] & 255) << 16 | (p[3] & 255) << 24, j7 = p[4] & 255 | (p[5] & 255) << 8 | (p[6] & 255) << 16 | (p[7] & 255) << 24, j8 = p[8] & 255 | (p[9] & 255) << 8 | (p[10] & 255) << 16 | (p[11] & 255) << 24, j9 = p[12] & 255 | (p[13] & 255) << 8 | (p[14] & 255) << 16 | (p[15] & 255) << 24, j10 = c2[8] & 255 | (c2[9] & 255) << 8 | (c2[10] & 255) << 16 | (c2[11] & 255) << 24, j11 = k[16] & 255 | (k[17] & 255) << 8 | (k[18] & 255) << 16 | (k[19] & 255) << 24, j12 = k[20] & 255 | (k[21] & 255) << 8 | (k[22] & 255) << 16 | (k[23] & 255) << 24, j13 = k[24] & 255 | (k[25] & 255) << 8 | (k[26] & 255) << 16 | (k[27] & 255) << 24, j14 = k[28] & 255 | (k[29] & 255) << 8 | (k[30] & 255) << 16 | (k[31] & 255) << 24, j15 = c2[12] & 255 | (c2[13] & 255) << 8 | (c2[14] & 255) << 16 | (c2[15] & 255) << 24;
        var x0 = j0, x1 = j1, x2 = j2, x3 = j3, x4 = j4, x5 = j5, x6 = j6, x7 = j7, x8 = j8, x9 = j9, x10 = j10, x11 = j11, x12 = j12, x13 = j13, x14 = j14, x15 = j15, u;
        for (var i = 0; i < 20; i += 2) {
          u = x0 + x12 | 0;
          x4 ^= u << 7 | u >>> 32 - 7;
          u = x4 + x0 | 0;
          x8 ^= u << 9 | u >>> 32 - 9;
          u = x8 + x4 | 0;
          x12 ^= u << 13 | u >>> 32 - 13;
          u = x12 + x8 | 0;
          x0 ^= u << 18 | u >>> 32 - 18;
          u = x5 + x1 | 0;
          x9 ^= u << 7 | u >>> 32 - 7;
          u = x9 + x5 | 0;
          x13 ^= u << 9 | u >>> 32 - 9;
          u = x13 + x9 | 0;
          x1 ^= u << 13 | u >>> 32 - 13;
          u = x1 + x13 | 0;
          x5 ^= u << 18 | u >>> 32 - 18;
          u = x10 + x6 | 0;
          x14 ^= u << 7 | u >>> 32 - 7;
          u = x14 + x10 | 0;
          x2 ^= u << 9 | u >>> 32 - 9;
          u = x2 + x14 | 0;
          x6 ^= u << 13 | u >>> 32 - 13;
          u = x6 + x2 | 0;
          x10 ^= u << 18 | u >>> 32 - 18;
          u = x15 + x11 | 0;
          x3 ^= u << 7 | u >>> 32 - 7;
          u = x3 + x15 | 0;
          x7 ^= u << 9 | u >>> 32 - 9;
          u = x7 + x3 | 0;
          x11 ^= u << 13 | u >>> 32 - 13;
          u = x11 + x7 | 0;
          x15 ^= u << 18 | u >>> 32 - 18;
          u = x0 + x3 | 0;
          x1 ^= u << 7 | u >>> 32 - 7;
          u = x1 + x0 | 0;
          x2 ^= u << 9 | u >>> 32 - 9;
          u = x2 + x1 | 0;
          x3 ^= u << 13 | u >>> 32 - 13;
          u = x3 + x2 | 0;
          x0 ^= u << 18 | u >>> 32 - 18;
          u = x5 + x4 | 0;
          x6 ^= u << 7 | u >>> 32 - 7;
          u = x6 + x5 | 0;
          x7 ^= u << 9 | u >>> 32 - 9;
          u = x7 + x6 | 0;
          x4 ^= u << 13 | u >>> 32 - 13;
          u = x4 + x7 | 0;
          x5 ^= u << 18 | u >>> 32 - 18;
          u = x10 + x9 | 0;
          x11 ^= u << 7 | u >>> 32 - 7;
          u = x11 + x10 | 0;
          x8 ^= u << 9 | u >>> 32 - 9;
          u = x8 + x11 | 0;
          x9 ^= u << 13 | u >>> 32 - 13;
          u = x9 + x8 | 0;
          x10 ^= u << 18 | u >>> 32 - 18;
          u = x15 + x14 | 0;
          x12 ^= u << 7 | u >>> 32 - 7;
          u = x12 + x15 | 0;
          x13 ^= u << 9 | u >>> 32 - 9;
          u = x13 + x12 | 0;
          x14 ^= u << 13 | u >>> 32 - 13;
          u = x14 + x13 | 0;
          x15 ^= u << 18 | u >>> 32 - 18;
        }
        x0 = x0 + j0 | 0;
        x1 = x1 + j1 | 0;
        x2 = x2 + j2 | 0;
        x3 = x3 + j3 | 0;
        x4 = x4 + j4 | 0;
        x5 = x5 + j5 | 0;
        x6 = x6 + j6 | 0;
        x7 = x7 + j7 | 0;
        x8 = x8 + j8 | 0;
        x9 = x9 + j9 | 0;
        x10 = x10 + j10 | 0;
        x11 = x11 + j11 | 0;
        x12 = x12 + j12 | 0;
        x13 = x13 + j13 | 0;
        x14 = x14 + j14 | 0;
        x15 = x15 + j15 | 0;
        o[0] = x0 >>> 0 & 255;
        o[1] = x0 >>> 8 & 255;
        o[2] = x0 >>> 16 & 255;
        o[3] = x0 >>> 24 & 255;
        o[4] = x1 >>> 0 & 255;
        o[5] = x1 >>> 8 & 255;
        o[6] = x1 >>> 16 & 255;
        o[7] = x1 >>> 24 & 255;
        o[8] = x2 >>> 0 & 255;
        o[9] = x2 >>> 8 & 255;
        o[10] = x2 >>> 16 & 255;
        o[11] = x2 >>> 24 & 255;
        o[12] = x3 >>> 0 & 255;
        o[13] = x3 >>> 8 & 255;
        o[14] = x3 >>> 16 & 255;
        o[15] = x3 >>> 24 & 255;
        o[16] = x4 >>> 0 & 255;
        o[17] = x4 >>> 8 & 255;
        o[18] = x4 >>> 16 & 255;
        o[19] = x4 >>> 24 & 255;
        o[20] = x5 >>> 0 & 255;
        o[21] = x5 >>> 8 & 255;
        o[22] = x5 >>> 16 & 255;
        o[23] = x5 >>> 24 & 255;
        o[24] = x6 >>> 0 & 255;
        o[25] = x6 >>> 8 & 255;
        o[26] = x6 >>> 16 & 255;
        o[27] = x6 >>> 24 & 255;
        o[28] = x7 >>> 0 & 255;
        o[29] = x7 >>> 8 & 255;
        o[30] = x7 >>> 16 & 255;
        o[31] = x7 >>> 24 & 255;
        o[32] = x8 >>> 0 & 255;
        o[33] = x8 >>> 8 & 255;
        o[34] = x8 >>> 16 & 255;
        o[35] = x8 >>> 24 & 255;
        o[36] = x9 >>> 0 & 255;
        o[37] = x9 >>> 8 & 255;
        o[38] = x9 >>> 16 & 255;
        o[39] = x9 >>> 24 & 255;
        o[40] = x10 >>> 0 & 255;
        o[41] = x10 >>> 8 & 255;
        o[42] = x10 >>> 16 & 255;
        o[43] = x10 >>> 24 & 255;
        o[44] = x11 >>> 0 & 255;
        o[45] = x11 >>> 8 & 255;
        o[46] = x11 >>> 16 & 255;
        o[47] = x11 >>> 24 & 255;
        o[48] = x12 >>> 0 & 255;
        o[49] = x12 >>> 8 & 255;
        o[50] = x12 >>> 16 & 255;
        o[51] = x12 >>> 24 & 255;
        o[52] = x13 >>> 0 & 255;
        o[53] = x13 >>> 8 & 255;
        o[54] = x13 >>> 16 & 255;
        o[55] = x13 >>> 24 & 255;
        o[56] = x14 >>> 0 & 255;
        o[57] = x14 >>> 8 & 255;
        o[58] = x14 >>> 16 & 255;
        o[59] = x14 >>> 24 & 255;
        o[60] = x15 >>> 0 & 255;
        o[61] = x15 >>> 8 & 255;
        o[62] = x15 >>> 16 & 255;
        o[63] = x15 >>> 24 & 255;
      }
      function core_hsalsa20(o, p, k, c2) {
        var j0 = c2[0] & 255 | (c2[1] & 255) << 8 | (c2[2] & 255) << 16 | (c2[3] & 255) << 24, j1 = k[0] & 255 | (k[1] & 255) << 8 | (k[2] & 255) << 16 | (k[3] & 255) << 24, j2 = k[4] & 255 | (k[5] & 255) << 8 | (k[6] & 255) << 16 | (k[7] & 255) << 24, j3 = k[8] & 255 | (k[9] & 255) << 8 | (k[10] & 255) << 16 | (k[11] & 255) << 24, j4 = k[12] & 255 | (k[13] & 255) << 8 | (k[14] & 255) << 16 | (k[15] & 255) << 24, j5 = c2[4] & 255 | (c2[5] & 255) << 8 | (c2[6] & 255) << 16 | (c2[7] & 255) << 24, j6 = p[0] & 255 | (p[1] & 255) << 8 | (p[2] & 255) << 16 | (p[3] & 255) << 24, j7 = p[4] & 255 | (p[5] & 255) << 8 | (p[6] & 255) << 16 | (p[7] & 255) << 24, j8 = p[8] & 255 | (p[9] & 255) << 8 | (p[10] & 255) << 16 | (p[11] & 255) << 24, j9 = p[12] & 255 | (p[13] & 255) << 8 | (p[14] & 255) << 16 | (p[15] & 255) << 24, j10 = c2[8] & 255 | (c2[9] & 255) << 8 | (c2[10] & 255) << 16 | (c2[11] & 255) << 24, j11 = k[16] & 255 | (k[17] & 255) << 8 | (k[18] & 255) << 16 | (k[19] & 255) << 24, j12 = k[20] & 255 | (k[21] & 255) << 8 | (k[22] & 255) << 16 | (k[23] & 255) << 24, j13 = k[24] & 255 | (k[25] & 255) << 8 | (k[26] & 255) << 16 | (k[27] & 255) << 24, j14 = k[28] & 255 | (k[29] & 255) << 8 | (k[30] & 255) << 16 | (k[31] & 255) << 24, j15 = c2[12] & 255 | (c2[13] & 255) << 8 | (c2[14] & 255) << 16 | (c2[15] & 255) << 24;
        var x0 = j0, x1 = j1, x2 = j2, x3 = j3, x4 = j4, x5 = j5, x6 = j6, x7 = j7, x8 = j8, x9 = j9, x10 = j10, x11 = j11, x12 = j12, x13 = j13, x14 = j14, x15 = j15, u;
        for (var i = 0; i < 20; i += 2) {
          u = x0 + x12 | 0;
          x4 ^= u << 7 | u >>> 32 - 7;
          u = x4 + x0 | 0;
          x8 ^= u << 9 | u >>> 32 - 9;
          u = x8 + x4 | 0;
          x12 ^= u << 13 | u >>> 32 - 13;
          u = x12 + x8 | 0;
          x0 ^= u << 18 | u >>> 32 - 18;
          u = x5 + x1 | 0;
          x9 ^= u << 7 | u >>> 32 - 7;
          u = x9 + x5 | 0;
          x13 ^= u << 9 | u >>> 32 - 9;
          u = x13 + x9 | 0;
          x1 ^= u << 13 | u >>> 32 - 13;
          u = x1 + x13 | 0;
          x5 ^= u << 18 | u >>> 32 - 18;
          u = x10 + x6 | 0;
          x14 ^= u << 7 | u >>> 32 - 7;
          u = x14 + x10 | 0;
          x2 ^= u << 9 | u >>> 32 - 9;
          u = x2 + x14 | 0;
          x6 ^= u << 13 | u >>> 32 - 13;
          u = x6 + x2 | 0;
          x10 ^= u << 18 | u >>> 32 - 18;
          u = x15 + x11 | 0;
          x3 ^= u << 7 | u >>> 32 - 7;
          u = x3 + x15 | 0;
          x7 ^= u << 9 | u >>> 32 - 9;
          u = x7 + x3 | 0;
          x11 ^= u << 13 | u >>> 32 - 13;
          u = x11 + x7 | 0;
          x15 ^= u << 18 | u >>> 32 - 18;
          u = x0 + x3 | 0;
          x1 ^= u << 7 | u >>> 32 - 7;
          u = x1 + x0 | 0;
          x2 ^= u << 9 | u >>> 32 - 9;
          u = x2 + x1 | 0;
          x3 ^= u << 13 | u >>> 32 - 13;
          u = x3 + x2 | 0;
          x0 ^= u << 18 | u >>> 32 - 18;
          u = x5 + x4 | 0;
          x6 ^= u << 7 | u >>> 32 - 7;
          u = x6 + x5 | 0;
          x7 ^= u << 9 | u >>> 32 - 9;
          u = x7 + x6 | 0;
          x4 ^= u << 13 | u >>> 32 - 13;
          u = x4 + x7 | 0;
          x5 ^= u << 18 | u >>> 32 - 18;
          u = x10 + x9 | 0;
          x11 ^= u << 7 | u >>> 32 - 7;
          u = x11 + x10 | 0;
          x8 ^= u << 9 | u >>> 32 - 9;
          u = x8 + x11 | 0;
          x9 ^= u << 13 | u >>> 32 - 13;
          u = x9 + x8 | 0;
          x10 ^= u << 18 | u >>> 32 - 18;
          u = x15 + x14 | 0;
          x12 ^= u << 7 | u >>> 32 - 7;
          u = x12 + x15 | 0;
          x13 ^= u << 9 | u >>> 32 - 9;
          u = x13 + x12 | 0;
          x14 ^= u << 13 | u >>> 32 - 13;
          u = x14 + x13 | 0;
          x15 ^= u << 18 | u >>> 32 - 18;
        }
        o[0] = x0 >>> 0 & 255;
        o[1] = x0 >>> 8 & 255;
        o[2] = x0 >>> 16 & 255;
        o[3] = x0 >>> 24 & 255;
        o[4] = x5 >>> 0 & 255;
        o[5] = x5 >>> 8 & 255;
        o[6] = x5 >>> 16 & 255;
        o[7] = x5 >>> 24 & 255;
        o[8] = x10 >>> 0 & 255;
        o[9] = x10 >>> 8 & 255;
        o[10] = x10 >>> 16 & 255;
        o[11] = x10 >>> 24 & 255;
        o[12] = x15 >>> 0 & 255;
        o[13] = x15 >>> 8 & 255;
        o[14] = x15 >>> 16 & 255;
        o[15] = x15 >>> 24 & 255;
        o[16] = x6 >>> 0 & 255;
        o[17] = x6 >>> 8 & 255;
        o[18] = x6 >>> 16 & 255;
        o[19] = x6 >>> 24 & 255;
        o[20] = x7 >>> 0 & 255;
        o[21] = x7 >>> 8 & 255;
        o[22] = x7 >>> 16 & 255;
        o[23] = x7 >>> 24 & 255;
        o[24] = x8 >>> 0 & 255;
        o[25] = x8 >>> 8 & 255;
        o[26] = x8 >>> 16 & 255;
        o[27] = x8 >>> 24 & 255;
        o[28] = x9 >>> 0 & 255;
        o[29] = x9 >>> 8 & 255;
        o[30] = x9 >>> 16 & 255;
        o[31] = x9 >>> 24 & 255;
      }
      function crypto_core_salsa20(out, inp, k, c2) {
        core_salsa20(out, inp, k, c2);
      }
      function crypto_core_hsalsa20(out, inp, k, c2) {
        core_hsalsa20(out, inp, k, c2);
      }
      var sigma = new Uint8Array([101, 120, 112, 97, 110, 100, 32, 51, 50, 45, 98, 121, 116, 101, 32, 107]);
      function crypto_stream_salsa20_xor(c2, cpos, m, mpos, b, n, k) {
        var z = new Uint8Array(16), x = new Uint8Array(64);
        var u, i;
        for (i = 0; i < 16; i++) z[i] = 0;
        for (i = 0; i < 8; i++) z[i] = n[i];
        while (b >= 64) {
          crypto_core_salsa20(x, z, k, sigma);
          for (i = 0; i < 64; i++) c2[cpos + i] = m[mpos + i] ^ x[i];
          u = 1;
          for (i = 8; i < 16; i++) {
            u = u + (z[i] & 255) | 0;
            z[i] = u & 255;
            u >>>= 8;
          }
          b -= 64;
          cpos += 64;
          mpos += 64;
        }
        if (b > 0) {
          crypto_core_salsa20(x, z, k, sigma);
          for (i = 0; i < b; i++) c2[cpos + i] = m[mpos + i] ^ x[i];
        }
        return 0;
      }
      function crypto_stream_salsa20(c2, cpos, b, n, k) {
        var z = new Uint8Array(16), x = new Uint8Array(64);
        var u, i;
        for (i = 0; i < 16; i++) z[i] = 0;
        for (i = 0; i < 8; i++) z[i] = n[i];
        while (b >= 64) {
          crypto_core_salsa20(x, z, k, sigma);
          for (i = 0; i < 64; i++) c2[cpos + i] = x[i];
          u = 1;
          for (i = 8; i < 16; i++) {
            u = u + (z[i] & 255) | 0;
            z[i] = u & 255;
            u >>>= 8;
          }
          b -= 64;
          cpos += 64;
        }
        if (b > 0) {
          crypto_core_salsa20(x, z, k, sigma);
          for (i = 0; i < b; i++) c2[cpos + i] = x[i];
        }
        return 0;
      }
      function crypto_stream(c2, cpos, d, n, k) {
        var s = new Uint8Array(32);
        crypto_core_hsalsa20(s, n, k, sigma);
        var sn = new Uint8Array(8);
        for (var i = 0; i < 8; i++) sn[i] = n[i + 16];
        return crypto_stream_salsa20(c2, cpos, d, sn, s);
      }
      function crypto_stream_xor(c2, cpos, m, mpos, d, n, k) {
        var s = new Uint8Array(32);
        crypto_core_hsalsa20(s, n, k, sigma);
        var sn = new Uint8Array(8);
        for (var i = 0; i < 8; i++) sn[i] = n[i + 16];
        return crypto_stream_salsa20_xor(c2, cpos, m, mpos, d, sn, s);
      }
      var poly1305 = function(key) {
        this.buffer = new Uint8Array(16);
        this.r = new Uint16Array(10);
        this.h = new Uint16Array(10);
        this.pad = new Uint16Array(8);
        this.leftover = 0;
        this.fin = 0;
        var t0, t1, t2, t3, t4, t5, t6, t7;
        t0 = key[0] & 255 | (key[1] & 255) << 8;
        this.r[0] = t0 & 8191;
        t1 = key[2] & 255 | (key[3] & 255) << 8;
        this.r[1] = (t0 >>> 13 | t1 << 3) & 8191;
        t2 = key[4] & 255 | (key[5] & 255) << 8;
        this.r[2] = (t1 >>> 10 | t2 << 6) & 7939;
        t3 = key[6] & 255 | (key[7] & 255) << 8;
        this.r[3] = (t2 >>> 7 | t3 << 9) & 8191;
        t4 = key[8] & 255 | (key[9] & 255) << 8;
        this.r[4] = (t3 >>> 4 | t4 << 12) & 255;
        this.r[5] = t4 >>> 1 & 8190;
        t5 = key[10] & 255 | (key[11] & 255) << 8;
        this.r[6] = (t4 >>> 14 | t5 << 2) & 8191;
        t6 = key[12] & 255 | (key[13] & 255) << 8;
        this.r[7] = (t5 >>> 11 | t6 << 5) & 8065;
        t7 = key[14] & 255 | (key[15] & 255) << 8;
        this.r[8] = (t6 >>> 8 | t7 << 8) & 8191;
        this.r[9] = t7 >>> 5 & 127;
        this.pad[0] = key[16] & 255 | (key[17] & 255) << 8;
        this.pad[1] = key[18] & 255 | (key[19] & 255) << 8;
        this.pad[2] = key[20] & 255 | (key[21] & 255) << 8;
        this.pad[3] = key[22] & 255 | (key[23] & 255) << 8;
        this.pad[4] = key[24] & 255 | (key[25] & 255) << 8;
        this.pad[5] = key[26] & 255 | (key[27] & 255) << 8;
        this.pad[6] = key[28] & 255 | (key[29] & 255) << 8;
        this.pad[7] = key[30] & 255 | (key[31] & 255) << 8;
      };
      poly1305.prototype.blocks = function(m, mpos, bytes) {
        var hibit = this.fin ? 0 : 1 << 11;
        var t0, t1, t2, t3, t4, t5, t6, t7, c2;
        var d0, d1, d2, d3, d4, d5, d6, d7, d8, d9;
        var h0 = this.h[0], h1 = this.h[1], h2 = this.h[2], h3 = this.h[3], h4 = this.h[4], h5 = this.h[5], h6 = this.h[6], h7 = this.h[7], h8 = this.h[8], h9 = this.h[9];
        var r0 = this.r[0], r1 = this.r[1], r2 = this.r[2], r3 = this.r[3], r4 = this.r[4], r5 = this.r[5], r6 = this.r[6], r7 = this.r[7], r8 = this.r[8], r9 = this.r[9];
        while (bytes >= 16) {
          t0 = m[mpos + 0] & 255 | (m[mpos + 1] & 255) << 8;
          h0 += t0 & 8191;
          t1 = m[mpos + 2] & 255 | (m[mpos + 3] & 255) << 8;
          h1 += (t0 >>> 13 | t1 << 3) & 8191;
          t2 = m[mpos + 4] & 255 | (m[mpos + 5] & 255) << 8;
          h2 += (t1 >>> 10 | t2 << 6) & 8191;
          t3 = m[mpos + 6] & 255 | (m[mpos + 7] & 255) << 8;
          h3 += (t2 >>> 7 | t3 << 9) & 8191;
          t4 = m[mpos + 8] & 255 | (m[mpos + 9] & 255) << 8;
          h4 += (t3 >>> 4 | t4 << 12) & 8191;
          h5 += t4 >>> 1 & 8191;
          t5 = m[mpos + 10] & 255 | (m[mpos + 11] & 255) << 8;
          h6 += (t4 >>> 14 | t5 << 2) & 8191;
          t6 = m[mpos + 12] & 255 | (m[mpos + 13] & 255) << 8;
          h7 += (t5 >>> 11 | t6 << 5) & 8191;
          t7 = m[mpos + 14] & 255 | (m[mpos + 15] & 255) << 8;
          h8 += (t6 >>> 8 | t7 << 8) & 8191;
          h9 += t7 >>> 5 | hibit;
          c2 = 0;
          d0 = c2;
          d0 += h0 * r0;
          d0 += h1 * (5 * r9);
          d0 += h2 * (5 * r8);
          d0 += h3 * (5 * r7);
          d0 += h4 * (5 * r6);
          c2 = d0 >>> 13;
          d0 &= 8191;
          d0 += h5 * (5 * r5);
          d0 += h6 * (5 * r4);
          d0 += h7 * (5 * r3);
          d0 += h8 * (5 * r2);
          d0 += h9 * (5 * r1);
          c2 += d0 >>> 13;
          d0 &= 8191;
          d1 = c2;
          d1 += h0 * r1;
          d1 += h1 * r0;
          d1 += h2 * (5 * r9);
          d1 += h3 * (5 * r8);
          d1 += h4 * (5 * r7);
          c2 = d1 >>> 13;
          d1 &= 8191;
          d1 += h5 * (5 * r6);
          d1 += h6 * (5 * r5);
          d1 += h7 * (5 * r4);
          d1 += h8 * (5 * r3);
          d1 += h9 * (5 * r2);
          c2 += d1 >>> 13;
          d1 &= 8191;
          d2 = c2;
          d2 += h0 * r2;
          d2 += h1 * r1;
          d2 += h2 * r0;
          d2 += h3 * (5 * r9);
          d2 += h4 * (5 * r8);
          c2 = d2 >>> 13;
          d2 &= 8191;
          d2 += h5 * (5 * r7);
          d2 += h6 * (5 * r6);
          d2 += h7 * (5 * r5);
          d2 += h8 * (5 * r4);
          d2 += h9 * (5 * r3);
          c2 += d2 >>> 13;
          d2 &= 8191;
          d3 = c2;
          d3 += h0 * r3;
          d3 += h1 * r2;
          d3 += h2 * r1;
          d3 += h3 * r0;
          d3 += h4 * (5 * r9);
          c2 = d3 >>> 13;
          d3 &= 8191;
          d3 += h5 * (5 * r8);
          d3 += h6 * (5 * r7);
          d3 += h7 * (5 * r6);
          d3 += h8 * (5 * r5);
          d3 += h9 * (5 * r4);
          c2 += d3 >>> 13;
          d3 &= 8191;
          d4 = c2;
          d4 += h0 * r4;
          d4 += h1 * r3;
          d4 += h2 * r2;
          d4 += h3 * r1;
          d4 += h4 * r0;
          c2 = d4 >>> 13;
          d4 &= 8191;
          d4 += h5 * (5 * r9);
          d4 += h6 * (5 * r8);
          d4 += h7 * (5 * r7);
          d4 += h8 * (5 * r6);
          d4 += h9 * (5 * r5);
          c2 += d4 >>> 13;
          d4 &= 8191;
          d5 = c2;
          d5 += h0 * r5;
          d5 += h1 * r4;
          d5 += h2 * r3;
          d5 += h3 * r2;
          d5 += h4 * r1;
          c2 = d5 >>> 13;
          d5 &= 8191;
          d5 += h5 * r0;
          d5 += h6 * (5 * r9);
          d5 += h7 * (5 * r8);
          d5 += h8 * (5 * r7);
          d5 += h9 * (5 * r6);
          c2 += d5 >>> 13;
          d5 &= 8191;
          d6 = c2;
          d6 += h0 * r6;
          d6 += h1 * r5;
          d6 += h2 * r4;
          d6 += h3 * r3;
          d6 += h4 * r2;
          c2 = d6 >>> 13;
          d6 &= 8191;
          d6 += h5 * r1;
          d6 += h6 * r0;
          d6 += h7 * (5 * r9);
          d6 += h8 * (5 * r8);
          d6 += h9 * (5 * r7);
          c2 += d6 >>> 13;
          d6 &= 8191;
          d7 = c2;
          d7 += h0 * r7;
          d7 += h1 * r6;
          d7 += h2 * r5;
          d7 += h3 * r4;
          d7 += h4 * r3;
          c2 = d7 >>> 13;
          d7 &= 8191;
          d7 += h5 * r2;
          d7 += h6 * r1;
          d7 += h7 * r0;
          d7 += h8 * (5 * r9);
          d7 += h9 * (5 * r8);
          c2 += d7 >>> 13;
          d7 &= 8191;
          d8 = c2;
          d8 += h0 * r8;
          d8 += h1 * r7;
          d8 += h2 * r6;
          d8 += h3 * r5;
          d8 += h4 * r4;
          c2 = d8 >>> 13;
          d8 &= 8191;
          d8 += h5 * r3;
          d8 += h6 * r2;
          d8 += h7 * r1;
          d8 += h8 * r0;
          d8 += h9 * (5 * r9);
          c2 += d8 >>> 13;
          d8 &= 8191;
          d9 = c2;
          d9 += h0 * r9;
          d9 += h1 * r8;
          d9 += h2 * r7;
          d9 += h3 * r6;
          d9 += h4 * r5;
          c2 = d9 >>> 13;
          d9 &= 8191;
          d9 += h5 * r4;
          d9 += h6 * r3;
          d9 += h7 * r2;
          d9 += h8 * r1;
          d9 += h9 * r0;
          c2 += d9 >>> 13;
          d9 &= 8191;
          c2 = (c2 << 2) + c2 | 0;
          c2 = c2 + d0 | 0;
          d0 = c2 & 8191;
          c2 = c2 >>> 13;
          d1 += c2;
          h0 = d0;
          h1 = d1;
          h2 = d2;
          h3 = d3;
          h4 = d4;
          h5 = d5;
          h6 = d6;
          h7 = d7;
          h8 = d8;
          h9 = d9;
          mpos += 16;
          bytes -= 16;
        }
        this.h[0] = h0;
        this.h[1] = h1;
        this.h[2] = h2;
        this.h[3] = h3;
        this.h[4] = h4;
        this.h[5] = h5;
        this.h[6] = h6;
        this.h[7] = h7;
        this.h[8] = h8;
        this.h[9] = h9;
      };
      poly1305.prototype.finish = function(mac2, macpos) {
        var g = new Uint16Array(10);
        var c2, mask, f, i;
        if (this.leftover) {
          i = this.leftover;
          this.buffer[i++] = 1;
          for (; i < 16; i++) this.buffer[i] = 0;
          this.fin = 1;
          this.blocks(this.buffer, 0, 16);
        }
        c2 = this.h[1] >>> 13;
        this.h[1] &= 8191;
        for (i = 2; i < 10; i++) {
          this.h[i] += c2;
          c2 = this.h[i] >>> 13;
          this.h[i] &= 8191;
        }
        this.h[0] += c2 * 5;
        c2 = this.h[0] >>> 13;
        this.h[0] &= 8191;
        this.h[1] += c2;
        c2 = this.h[1] >>> 13;
        this.h[1] &= 8191;
        this.h[2] += c2;
        g[0] = this.h[0] + 5;
        c2 = g[0] >>> 13;
        g[0] &= 8191;
        for (i = 1; i < 10; i++) {
          g[i] = this.h[i] + c2;
          c2 = g[i] >>> 13;
          g[i] &= 8191;
        }
        g[9] -= 1 << 13;
        mask = (c2 ^ 1) - 1;
        for (i = 0; i < 10; i++) g[i] &= mask;
        mask = ~mask;
        for (i = 0; i < 10; i++) this.h[i] = this.h[i] & mask | g[i];
        this.h[0] = (this.h[0] | this.h[1] << 13) & 65535;
        this.h[1] = (this.h[1] >>> 3 | this.h[2] << 10) & 65535;
        this.h[2] = (this.h[2] >>> 6 | this.h[3] << 7) & 65535;
        this.h[3] = (this.h[3] >>> 9 | this.h[4] << 4) & 65535;
        this.h[4] = (this.h[4] >>> 12 | this.h[5] << 1 | this.h[6] << 14) & 65535;
        this.h[5] = (this.h[6] >>> 2 | this.h[7] << 11) & 65535;
        this.h[6] = (this.h[7] >>> 5 | this.h[8] << 8) & 65535;
        this.h[7] = (this.h[8] >>> 8 | this.h[9] << 5) & 65535;
        f = this.h[0] + this.pad[0];
        this.h[0] = f & 65535;
        for (i = 1; i < 8; i++) {
          f = (this.h[i] + this.pad[i] | 0) + (f >>> 16) | 0;
          this.h[i] = f & 65535;
        }
        mac2[macpos + 0] = this.h[0] >>> 0 & 255;
        mac2[macpos + 1] = this.h[0] >>> 8 & 255;
        mac2[macpos + 2] = this.h[1] >>> 0 & 255;
        mac2[macpos + 3] = this.h[1] >>> 8 & 255;
        mac2[macpos + 4] = this.h[2] >>> 0 & 255;
        mac2[macpos + 5] = this.h[2] >>> 8 & 255;
        mac2[macpos + 6] = this.h[3] >>> 0 & 255;
        mac2[macpos + 7] = this.h[3] >>> 8 & 255;
        mac2[macpos + 8] = this.h[4] >>> 0 & 255;
        mac2[macpos + 9] = this.h[4] >>> 8 & 255;
        mac2[macpos + 10] = this.h[5] >>> 0 & 255;
        mac2[macpos + 11] = this.h[5] >>> 8 & 255;
        mac2[macpos + 12] = this.h[6] >>> 0 & 255;
        mac2[macpos + 13] = this.h[6] >>> 8 & 255;
        mac2[macpos + 14] = this.h[7] >>> 0 & 255;
        mac2[macpos + 15] = this.h[7] >>> 8 & 255;
      };
      poly1305.prototype.update = function(m, mpos, bytes) {
        var i, want;
        if (this.leftover) {
          want = 16 - this.leftover;
          if (want > bytes)
            want = bytes;
          for (i = 0; i < want; i++)
            this.buffer[this.leftover + i] = m[mpos + i];
          bytes -= want;
          mpos += want;
          this.leftover += want;
          if (this.leftover < 16)
            return;
          this.blocks(this.buffer, 0, 16);
          this.leftover = 0;
        }
        if (bytes >= 16) {
          want = bytes - bytes % 16;
          this.blocks(m, mpos, want);
          mpos += want;
          bytes -= want;
        }
        if (bytes) {
          for (i = 0; i < bytes; i++)
            this.buffer[this.leftover + i] = m[mpos + i];
          this.leftover += bytes;
        }
      };
      function crypto_onetimeauth(out, outpos, m, mpos, n, k) {
        var s = new poly1305(k);
        s.update(m, mpos, n);
        s.finish(out, outpos);
        return 0;
      }
      function crypto_onetimeauth_verify(h, hpos, m, mpos, n, k) {
        var x = new Uint8Array(16);
        crypto_onetimeauth(x, 0, m, mpos, n, k);
        return crypto_verify_16(h, hpos, x, 0);
      }
      function crypto_secretbox(c2, m, d, n, k) {
        var i;
        if (d < 32) return -1;
        crypto_stream_xor(c2, 0, m, 0, d, n, k);
        crypto_onetimeauth(c2, 16, c2, 32, d - 32, c2);
        for (i = 0; i < 16; i++) c2[i] = 0;
        return 0;
      }
      function crypto_secretbox_open(m, c2, d, n, k) {
        var i;
        var x = new Uint8Array(32);
        if (d < 32) return -1;
        crypto_stream(x, 0, 32, n, k);
        if (crypto_onetimeauth_verify(c2, 16, c2, 32, d - 32, x) !== 0) return -1;
        crypto_stream_xor(m, 0, c2, 0, d, n, k);
        for (i = 0; i < 32; i++) m[i] = 0;
        return 0;
      }
      function set25519(r, a) {
        var i;
        for (i = 0; i < 16; i++) r[i] = a[i] | 0;
      }
      function car25519(o) {
        var i, v, c2 = 1;
        for (i = 0; i < 16; i++) {
          v = o[i] + c2 + 65535;
          c2 = Math.floor(v / 65536);
          o[i] = v - c2 * 65536;
        }
        o[0] += c2 - 1 + 37 * (c2 - 1);
      }
      function sel25519(p, q, b) {
        var t, c2 = ~(b - 1);
        for (var i = 0; i < 16; i++) {
          t = c2 & (p[i] ^ q[i]);
          p[i] ^= t;
          q[i] ^= t;
        }
      }
      function pack25519(o, n) {
        var i, j, b;
        var m = gf(), t = gf();
        for (i = 0; i < 16; i++) t[i] = n[i];
        car25519(t);
        car25519(t);
        car25519(t);
        for (j = 0; j < 2; j++) {
          m[0] = t[0] - 65517;
          for (i = 1; i < 15; i++) {
            m[i] = t[i] - 65535 - (m[i - 1] >> 16 & 1);
            m[i - 1] &= 65535;
          }
          m[15] = t[15] - 32767 - (m[14] >> 16 & 1);
          b = m[15] >> 16 & 1;
          m[14] &= 65535;
          sel25519(t, m, 1 - b);
        }
        for (i = 0; i < 16; i++) {
          o[2 * i] = t[i] & 255;
          o[2 * i + 1] = t[i] >> 8;
        }
      }
      function neq25519(a, b) {
        var c2 = new Uint8Array(32), d = new Uint8Array(32);
        pack25519(c2, a);
        pack25519(d, b);
        return crypto_verify_32(c2, 0, d, 0);
      }
      function par25519(a) {
        var d = new Uint8Array(32);
        pack25519(d, a);
        return d[0] & 1;
      }
      function unpack25519(o, n) {
        var i;
        for (i = 0; i < 16; i++) o[i] = n[2 * i] + (n[2 * i + 1] << 8);
        o[15] &= 32767;
      }
      function A(o, a, b) {
        for (var i = 0; i < 16; i++) o[i] = a[i] + b[i];
      }
      function Z(o, a, b) {
        for (var i = 0; i < 16; i++) o[i] = a[i] - b[i];
      }
      function M(o, a, b) {
        var v, c2, t0 = 0, t1 = 0, t2 = 0, t3 = 0, t4 = 0, t5 = 0, t6 = 0, t7 = 0, t8 = 0, t9 = 0, t10 = 0, t11 = 0, t12 = 0, t13 = 0, t14 = 0, t15 = 0, t16 = 0, t17 = 0, t18 = 0, t19 = 0, t20 = 0, t21 = 0, t22 = 0, t23 = 0, t24 = 0, t25 = 0, t26 = 0, t27 = 0, t28 = 0, t29 = 0, t30 = 0, b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3], b4 = b[4], b5 = b[5], b6 = b[6], b7 = b[7], b8 = b[8], b9 = b[9], b10 = b[10], b11 = b[11], b12 = b[12], b13 = b[13], b14 = b[14], b15 = b[15];
        v = a[0];
        t0 += v * b0;
        t1 += v * b1;
        t2 += v * b2;
        t3 += v * b3;
        t4 += v * b4;
        t5 += v * b5;
        t6 += v * b6;
        t7 += v * b7;
        t8 += v * b8;
        t9 += v * b9;
        t10 += v * b10;
        t11 += v * b11;
        t12 += v * b12;
        t13 += v * b13;
        t14 += v * b14;
        t15 += v * b15;
        v = a[1];
        t1 += v * b0;
        t2 += v * b1;
        t3 += v * b2;
        t4 += v * b3;
        t5 += v * b4;
        t6 += v * b5;
        t7 += v * b6;
        t8 += v * b7;
        t9 += v * b8;
        t10 += v * b9;
        t11 += v * b10;
        t12 += v * b11;
        t13 += v * b12;
        t14 += v * b13;
        t15 += v * b14;
        t16 += v * b15;
        v = a[2];
        t2 += v * b0;
        t3 += v * b1;
        t4 += v * b2;
        t5 += v * b3;
        t6 += v * b4;
        t7 += v * b5;
        t8 += v * b6;
        t9 += v * b7;
        t10 += v * b8;
        t11 += v * b9;
        t12 += v * b10;
        t13 += v * b11;
        t14 += v * b12;
        t15 += v * b13;
        t16 += v * b14;
        t17 += v * b15;
        v = a[3];
        t3 += v * b0;
        t4 += v * b1;
        t5 += v * b2;
        t6 += v * b3;
        t7 += v * b4;
        t8 += v * b5;
        t9 += v * b6;
        t10 += v * b7;
        t11 += v * b8;
        t12 += v * b9;
        t13 += v * b10;
        t14 += v * b11;
        t15 += v * b12;
        t16 += v * b13;
        t17 += v * b14;
        t18 += v * b15;
        v = a[4];
        t4 += v * b0;
        t5 += v * b1;
        t6 += v * b2;
        t7 += v * b3;
        t8 += v * b4;
        t9 += v * b5;
        t10 += v * b6;
        t11 += v * b7;
        t12 += v * b8;
        t13 += v * b9;
        t14 += v * b10;
        t15 += v * b11;
        t16 += v * b12;
        t17 += v * b13;
        t18 += v * b14;
        t19 += v * b15;
        v = a[5];
        t5 += v * b0;
        t6 += v * b1;
        t7 += v * b2;
        t8 += v * b3;
        t9 += v * b4;
        t10 += v * b5;
        t11 += v * b6;
        t12 += v * b7;
        t13 += v * b8;
        t14 += v * b9;
        t15 += v * b10;
        t16 += v * b11;
        t17 += v * b12;
        t18 += v * b13;
        t19 += v * b14;
        t20 += v * b15;
        v = a[6];
        t6 += v * b0;
        t7 += v * b1;
        t8 += v * b2;
        t9 += v * b3;
        t10 += v * b4;
        t11 += v * b5;
        t12 += v * b6;
        t13 += v * b7;
        t14 += v * b8;
        t15 += v * b9;
        t16 += v * b10;
        t17 += v * b11;
        t18 += v * b12;
        t19 += v * b13;
        t20 += v * b14;
        t21 += v * b15;
        v = a[7];
        t7 += v * b0;
        t8 += v * b1;
        t9 += v * b2;
        t10 += v * b3;
        t11 += v * b4;
        t12 += v * b5;
        t13 += v * b6;
        t14 += v * b7;
        t15 += v * b8;
        t16 += v * b9;
        t17 += v * b10;
        t18 += v * b11;
        t19 += v * b12;
        t20 += v * b13;
        t21 += v * b14;
        t22 += v * b15;
        v = a[8];
        t8 += v * b0;
        t9 += v * b1;
        t10 += v * b2;
        t11 += v * b3;
        t12 += v * b4;
        t13 += v * b5;
        t14 += v * b6;
        t15 += v * b7;
        t16 += v * b8;
        t17 += v * b9;
        t18 += v * b10;
        t19 += v * b11;
        t20 += v * b12;
        t21 += v * b13;
        t22 += v * b14;
        t23 += v * b15;
        v = a[9];
        t9 += v * b0;
        t10 += v * b1;
        t11 += v * b2;
        t12 += v * b3;
        t13 += v * b4;
        t14 += v * b5;
        t15 += v * b6;
        t16 += v * b7;
        t17 += v * b8;
        t18 += v * b9;
        t19 += v * b10;
        t20 += v * b11;
        t21 += v * b12;
        t22 += v * b13;
        t23 += v * b14;
        t24 += v * b15;
        v = a[10];
        t10 += v * b0;
        t11 += v * b1;
        t12 += v * b2;
        t13 += v * b3;
        t14 += v * b4;
        t15 += v * b5;
        t16 += v * b6;
        t17 += v * b7;
        t18 += v * b8;
        t19 += v * b9;
        t20 += v * b10;
        t21 += v * b11;
        t22 += v * b12;
        t23 += v * b13;
        t24 += v * b14;
        t25 += v * b15;
        v = a[11];
        t11 += v * b0;
        t12 += v * b1;
        t13 += v * b2;
        t14 += v * b3;
        t15 += v * b4;
        t16 += v * b5;
        t17 += v * b6;
        t18 += v * b7;
        t19 += v * b8;
        t20 += v * b9;
        t21 += v * b10;
        t22 += v * b11;
        t23 += v * b12;
        t24 += v * b13;
        t25 += v * b14;
        t26 += v * b15;
        v = a[12];
        t12 += v * b0;
        t13 += v * b1;
        t14 += v * b2;
        t15 += v * b3;
        t16 += v * b4;
        t17 += v * b5;
        t18 += v * b6;
        t19 += v * b7;
        t20 += v * b8;
        t21 += v * b9;
        t22 += v * b10;
        t23 += v * b11;
        t24 += v * b12;
        t25 += v * b13;
        t26 += v * b14;
        t27 += v * b15;
        v = a[13];
        t13 += v * b0;
        t14 += v * b1;
        t15 += v * b2;
        t16 += v * b3;
        t17 += v * b4;
        t18 += v * b5;
        t19 += v * b6;
        t20 += v * b7;
        t21 += v * b8;
        t22 += v * b9;
        t23 += v * b10;
        t24 += v * b11;
        t25 += v * b12;
        t26 += v * b13;
        t27 += v * b14;
        t28 += v * b15;
        v = a[14];
        t14 += v * b0;
        t15 += v * b1;
        t16 += v * b2;
        t17 += v * b3;
        t18 += v * b4;
        t19 += v * b5;
        t20 += v * b6;
        t21 += v * b7;
        t22 += v * b8;
        t23 += v * b9;
        t24 += v * b10;
        t25 += v * b11;
        t26 += v * b12;
        t27 += v * b13;
        t28 += v * b14;
        t29 += v * b15;
        v = a[15];
        t15 += v * b0;
        t16 += v * b1;
        t17 += v * b2;
        t18 += v * b3;
        t19 += v * b4;
        t20 += v * b5;
        t21 += v * b6;
        t22 += v * b7;
        t23 += v * b8;
        t24 += v * b9;
        t25 += v * b10;
        t26 += v * b11;
        t27 += v * b12;
        t28 += v * b13;
        t29 += v * b14;
        t30 += v * b15;
        t0 += 38 * t16;
        t1 += 38 * t17;
        t2 += 38 * t18;
        t3 += 38 * t19;
        t4 += 38 * t20;
        t5 += 38 * t21;
        t6 += 38 * t22;
        t7 += 38 * t23;
        t8 += 38 * t24;
        t9 += 38 * t25;
        t10 += 38 * t26;
        t11 += 38 * t27;
        t12 += 38 * t28;
        t13 += 38 * t29;
        t14 += 38 * t30;
        c2 = 1;
        v = t0 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t0 = v - c2 * 65536;
        v = t1 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t1 = v - c2 * 65536;
        v = t2 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t2 = v - c2 * 65536;
        v = t3 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t3 = v - c2 * 65536;
        v = t4 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t4 = v - c2 * 65536;
        v = t5 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t5 = v - c2 * 65536;
        v = t6 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t6 = v - c2 * 65536;
        v = t7 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t7 = v - c2 * 65536;
        v = t8 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t8 = v - c2 * 65536;
        v = t9 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t9 = v - c2 * 65536;
        v = t10 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t10 = v - c2 * 65536;
        v = t11 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t11 = v - c2 * 65536;
        v = t12 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t12 = v - c2 * 65536;
        v = t13 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t13 = v - c2 * 65536;
        v = t14 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t14 = v - c2 * 65536;
        v = t15 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t15 = v - c2 * 65536;
        t0 += c2 - 1 + 37 * (c2 - 1);
        c2 = 1;
        v = t0 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t0 = v - c2 * 65536;
        v = t1 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t1 = v - c2 * 65536;
        v = t2 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t2 = v - c2 * 65536;
        v = t3 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t3 = v - c2 * 65536;
        v = t4 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t4 = v - c2 * 65536;
        v = t5 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t5 = v - c2 * 65536;
        v = t6 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t6 = v - c2 * 65536;
        v = t7 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t7 = v - c2 * 65536;
        v = t8 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t8 = v - c2 * 65536;
        v = t9 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t9 = v - c2 * 65536;
        v = t10 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t10 = v - c2 * 65536;
        v = t11 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t11 = v - c2 * 65536;
        v = t12 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t12 = v - c2 * 65536;
        v = t13 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t13 = v - c2 * 65536;
        v = t14 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t14 = v - c2 * 65536;
        v = t15 + c2 + 65535;
        c2 = Math.floor(v / 65536);
        t15 = v - c2 * 65536;
        t0 += c2 - 1 + 37 * (c2 - 1);
        o[0] = t0;
        o[1] = t1;
        o[2] = t2;
        o[3] = t3;
        o[4] = t4;
        o[5] = t5;
        o[6] = t6;
        o[7] = t7;
        o[8] = t8;
        o[9] = t9;
        o[10] = t10;
        o[11] = t11;
        o[12] = t12;
        o[13] = t13;
        o[14] = t14;
        o[15] = t15;
      }
      function S(o, a) {
        M(o, a, a);
      }
      function inv25519(o, i) {
        var c2 = gf();
        var a;
        for (a = 0; a < 16; a++) c2[a] = i[a];
        for (a = 253; a >= 0; a--) {
          S(c2, c2);
          if (a !== 2 && a !== 4) M(c2, c2, i);
        }
        for (a = 0; a < 16; a++) o[a] = c2[a];
      }
      function pow2523(o, i) {
        var c2 = gf();
        var a;
        for (a = 0; a < 16; a++) c2[a] = i[a];
        for (a = 250; a >= 0; a--) {
          S(c2, c2);
          if (a !== 1) M(c2, c2, i);
        }
        for (a = 0; a < 16; a++) o[a] = c2[a];
      }
      function crypto_scalarmult(q, n, p) {
        var z = new Uint8Array(32);
        var x = new Float64Array(80), r, i;
        var a = gf(), b = gf(), c2 = gf(), d = gf(), e = gf(), f = gf();
        for (i = 0; i < 31; i++) z[i] = n[i];
        z[31] = n[31] & 127 | 64;
        z[0] &= 248;
        unpack25519(x, p);
        for (i = 0; i < 16; i++) {
          b[i] = x[i];
          d[i] = a[i] = c2[i] = 0;
        }
        a[0] = d[0] = 1;
        for (i = 254; i >= 0; --i) {
          r = z[i >>> 3] >>> (i & 7) & 1;
          sel25519(a, b, r);
          sel25519(c2, d, r);
          A(e, a, c2);
          Z(a, a, c2);
          A(c2, b, d);
          Z(b, b, d);
          S(d, e);
          S(f, a);
          M(a, c2, a);
          M(c2, b, e);
          A(e, a, c2);
          Z(a, a, c2);
          S(b, a);
          Z(c2, d, f);
          M(a, c2, _121665);
          A(a, a, d);
          M(c2, c2, a);
          M(a, d, f);
          M(d, b, x);
          S(b, e);
          sel25519(a, b, r);
          sel25519(c2, d, r);
        }
        for (i = 0; i < 16; i++) {
          x[i + 16] = a[i];
          x[i + 32] = c2[i];
          x[i + 48] = b[i];
          x[i + 64] = d[i];
        }
        var x32 = x.subarray(32);
        var x16 = x.subarray(16);
        inv25519(x32, x32);
        M(x16, x16, x32);
        pack25519(q, x16);
        return 0;
      }
      function crypto_scalarmult_base(q, n) {
        return crypto_scalarmult(q, n, _9);
      }
      function crypto_box_keypair(y, x) {
        randombytes(x, 32);
        return crypto_scalarmult_base(y, x);
      }
      function crypto_box_beforenm(k, y, x) {
        var s = new Uint8Array(32);
        crypto_scalarmult(s, x, y);
        return crypto_core_hsalsa20(k, _0, s, sigma);
      }
      var crypto_box_afternm = crypto_secretbox;
      var crypto_box_open_afternm = crypto_secretbox_open;
      function crypto_box(c2, m, d, n, y, x) {
        var k = new Uint8Array(32);
        crypto_box_beforenm(k, y, x);
        return crypto_box_afternm(c2, m, d, n, k);
      }
      function crypto_box_open(m, c2, d, n, y, x) {
        var k = new Uint8Array(32);
        crypto_box_beforenm(k, y, x);
        return crypto_box_open_afternm(m, c2, d, n, k);
      }
      var K = [
        1116352408,
        3609767458,
        1899447441,
        602891725,
        3049323471,
        3964484399,
        3921009573,
        2173295548,
        961987163,
        4081628472,
        1508970993,
        3053834265,
        2453635748,
        2937671579,
        2870763221,
        3664609560,
        3624381080,
        2734883394,
        310598401,
        1164996542,
        607225278,
        1323610764,
        1426881987,
        3590304994,
        1925078388,
        4068182383,
        2162078206,
        991336113,
        2614888103,
        633803317,
        3248222580,
        3479774868,
        3835390401,
        2666613458,
        4022224774,
        944711139,
        264347078,
        2341262773,
        604807628,
        2007800933,
        770255983,
        1495990901,
        1249150122,
        1856431235,
        1555081692,
        3175218132,
        1996064986,
        2198950837,
        2554220882,
        3999719339,
        2821834349,
        766784016,
        2952996808,
        2566594879,
        3210313671,
        3203337956,
        3336571891,
        1034457026,
        3584528711,
        2466948901,
        113926993,
        3758326383,
        338241895,
        168717936,
        666307205,
        1188179964,
        773529912,
        1546045734,
        1294757372,
        1522805485,
        1396182291,
        2643833823,
        1695183700,
        2343527390,
        1986661051,
        1014477480,
        2177026350,
        1206759142,
        2456956037,
        344077627,
        2730485921,
        1290863460,
        2820302411,
        3158454273,
        3259730800,
        3505952657,
        3345764771,
        106217008,
        3516065817,
        3606008344,
        3600352804,
        1432725776,
        4094571909,
        1467031594,
        275423344,
        851169720,
        430227734,
        3100823752,
        506948616,
        1363258195,
        659060556,
        3750685593,
        883997877,
        3785050280,
        958139571,
        3318307427,
        1322822218,
        3812723403,
        1537002063,
        2003034995,
        1747873779,
        3602036899,
        1955562222,
        1575990012,
        2024104815,
        1125592928,
        2227730452,
        2716904306,
        2361852424,
        442776044,
        2428436474,
        593698344,
        2756734187,
        3733110249,
        3204031479,
        2999351573,
        3329325298,
        3815920427,
        3391569614,
        3928383900,
        3515267271,
        566280711,
        3940187606,
        3454069534,
        4118630271,
        4000239992,
        116418474,
        1914138554,
        174292421,
        2731055270,
        289380356,
        3203993006,
        460393269,
        320620315,
        685471733,
        587496836,
        852142971,
        1086792851,
        1017036298,
        365543100,
        1126000580,
        2618297676,
        1288033470,
        3409855158,
        1501505948,
        4234509866,
        1607167915,
        987167468,
        1816402316,
        1246189591
      ];
      function crypto_hashblocks_hl(hh, hl, m, n) {
        var wh = new Int32Array(16), wl = new Int32Array(16), bh0, bh1, bh2, bh3, bh4, bh5, bh6, bh7, bl0, bl1, bl2, bl3, bl4, bl5, bl6, bl7, th, tl, i, j, h, l, a, b, c2, d;
        var ah0 = hh[0], ah1 = hh[1], ah2 = hh[2], ah3 = hh[3], ah4 = hh[4], ah5 = hh[5], ah6 = hh[6], ah7 = hh[7], al0 = hl[0], al1 = hl[1], al2 = hl[2], al3 = hl[3], al4 = hl[4], al5 = hl[5], al6 = hl[6], al7 = hl[7];
        var pos = 0;
        while (n >= 128) {
          for (i = 0; i < 16; i++) {
            j = 8 * i + pos;
            wh[i] = m[j + 0] << 24 | m[j + 1] << 16 | m[j + 2] << 8 | m[j + 3];
            wl[i] = m[j + 4] << 24 | m[j + 5] << 16 | m[j + 6] << 8 | m[j + 7];
          }
          for (i = 0; i < 80; i++) {
            bh0 = ah0;
            bh1 = ah1;
            bh2 = ah2;
            bh3 = ah3;
            bh4 = ah4;
            bh5 = ah5;
            bh6 = ah6;
            bh7 = ah7;
            bl0 = al0;
            bl1 = al1;
            bl2 = al2;
            bl3 = al3;
            bl4 = al4;
            bl5 = al5;
            bl6 = al6;
            bl7 = al7;
            h = ah7;
            l = al7;
            a = l & 65535;
            b = l >>> 16;
            c2 = h & 65535;
            d = h >>> 16;
            h = (ah4 >>> 14 | al4 << 32 - 14) ^ (ah4 >>> 18 | al4 << 32 - 18) ^ (al4 >>> 41 - 32 | ah4 << 32 - (41 - 32));
            l = (al4 >>> 14 | ah4 << 32 - 14) ^ (al4 >>> 18 | ah4 << 32 - 18) ^ (ah4 >>> 41 - 32 | al4 << 32 - (41 - 32));
            a += l & 65535;
            b += l >>> 16;
            c2 += h & 65535;
            d += h >>> 16;
            h = ah4 & ah5 ^ ~ah4 & ah6;
            l = al4 & al5 ^ ~al4 & al6;
            a += l & 65535;
            b += l >>> 16;
            c2 += h & 65535;
            d += h >>> 16;
            h = K[i * 2];
            l = K[i * 2 + 1];
            a += l & 65535;
            b += l >>> 16;
            c2 += h & 65535;
            d += h >>> 16;
            h = wh[i % 16];
            l = wl[i % 16];
            a += l & 65535;
            b += l >>> 16;
            c2 += h & 65535;
            d += h >>> 16;
            b += a >>> 16;
            c2 += b >>> 16;
            d += c2 >>> 16;
            th = c2 & 65535 | d << 16;
            tl = a & 65535 | b << 16;
            h = th;
            l = tl;
            a = l & 65535;
            b = l >>> 16;
            c2 = h & 65535;
            d = h >>> 16;
            h = (ah0 >>> 28 | al0 << 32 - 28) ^ (al0 >>> 34 - 32 | ah0 << 32 - (34 - 32)) ^ (al0 >>> 39 - 32 | ah0 << 32 - (39 - 32));
            l = (al0 >>> 28 | ah0 << 32 - 28) ^ (ah0 >>> 34 - 32 | al0 << 32 - (34 - 32)) ^ (ah0 >>> 39 - 32 | al0 << 32 - (39 - 32));
            a += l & 65535;
            b += l >>> 16;
            c2 += h & 65535;
            d += h >>> 16;
            h = ah0 & ah1 ^ ah0 & ah2 ^ ah1 & ah2;
            l = al0 & al1 ^ al0 & al2 ^ al1 & al2;
            a += l & 65535;
            b += l >>> 16;
            c2 += h & 65535;
            d += h >>> 16;
            b += a >>> 16;
            c2 += b >>> 16;
            d += c2 >>> 16;
            bh7 = c2 & 65535 | d << 16;
            bl7 = a & 65535 | b << 16;
            h = bh3;
            l = bl3;
            a = l & 65535;
            b = l >>> 16;
            c2 = h & 65535;
            d = h >>> 16;
            h = th;
            l = tl;
            a += l & 65535;
            b += l >>> 16;
            c2 += h & 65535;
            d += h >>> 16;
            b += a >>> 16;
            c2 += b >>> 16;
            d += c2 >>> 16;
            bh3 = c2 & 65535 | d << 16;
            bl3 = a & 65535 | b << 16;
            ah1 = bh0;
            ah2 = bh1;
            ah3 = bh2;
            ah4 = bh3;
            ah5 = bh4;
            ah6 = bh5;
            ah7 = bh6;
            ah0 = bh7;
            al1 = bl0;
            al2 = bl1;
            al3 = bl2;
            al4 = bl3;
            al5 = bl4;
            al6 = bl5;
            al7 = bl6;
            al0 = bl7;
            if (i % 16 === 15) {
              for (j = 0; j < 16; j++) {
                h = wh[j];
                l = wl[j];
                a = l & 65535;
                b = l >>> 16;
                c2 = h & 65535;
                d = h >>> 16;
                h = wh[(j + 9) % 16];
                l = wl[(j + 9) % 16];
                a += l & 65535;
                b += l >>> 16;
                c2 += h & 65535;
                d += h >>> 16;
                th = wh[(j + 1) % 16];
                tl = wl[(j + 1) % 16];
                h = (th >>> 1 | tl << 32 - 1) ^ (th >>> 8 | tl << 32 - 8) ^ th >>> 7;
                l = (tl >>> 1 | th << 32 - 1) ^ (tl >>> 8 | th << 32 - 8) ^ (tl >>> 7 | th << 32 - 7);
                a += l & 65535;
                b += l >>> 16;
                c2 += h & 65535;
                d += h >>> 16;
                th = wh[(j + 14) % 16];
                tl = wl[(j + 14) % 16];
                h = (th >>> 19 | tl << 32 - 19) ^ (tl >>> 61 - 32 | th << 32 - (61 - 32)) ^ th >>> 6;
                l = (tl >>> 19 | th << 32 - 19) ^ (th >>> 61 - 32 | tl << 32 - (61 - 32)) ^ (tl >>> 6 | th << 32 - 6);
                a += l & 65535;
                b += l >>> 16;
                c2 += h & 65535;
                d += h >>> 16;
                b += a >>> 16;
                c2 += b >>> 16;
                d += c2 >>> 16;
                wh[j] = c2 & 65535 | d << 16;
                wl[j] = a & 65535 | b << 16;
              }
            }
          }
          h = ah0;
          l = al0;
          a = l & 65535;
          b = l >>> 16;
          c2 = h & 65535;
          d = h >>> 16;
          h = hh[0];
          l = hl[0];
          a += l & 65535;
          b += l >>> 16;
          c2 += h & 65535;
          d += h >>> 16;
          b += a >>> 16;
          c2 += b >>> 16;
          d += c2 >>> 16;
          hh[0] = ah0 = c2 & 65535 | d << 16;
          hl[0] = al0 = a & 65535 | b << 16;
          h = ah1;
          l = al1;
          a = l & 65535;
          b = l >>> 16;
          c2 = h & 65535;
          d = h >>> 16;
          h = hh[1];
          l = hl[1];
          a += l & 65535;
          b += l >>> 16;
          c2 += h & 65535;
          d += h >>> 16;
          b += a >>> 16;
          c2 += b >>> 16;
          d += c2 >>> 16;
          hh[1] = ah1 = c2 & 65535 | d << 16;
          hl[1] = al1 = a & 65535 | b << 16;
          h = ah2;
          l = al2;
          a = l & 65535;
          b = l >>> 16;
          c2 = h & 65535;
          d = h >>> 16;
          h = hh[2];
          l = hl[2];
          a += l & 65535;
          b += l >>> 16;
          c2 += h & 65535;
          d += h >>> 16;
          b += a >>> 16;
          c2 += b >>> 16;
          d += c2 >>> 16;
          hh[2] = ah2 = c2 & 65535 | d << 16;
          hl[2] = al2 = a & 65535 | b << 16;
          h = ah3;
          l = al3;
          a = l & 65535;
          b = l >>> 16;
          c2 = h & 65535;
          d = h >>> 16;
          h = hh[3];
          l = hl[3];
          a += l & 65535;
          b += l >>> 16;
          c2 += h & 65535;
          d += h >>> 16;
          b += a >>> 16;
          c2 += b >>> 16;
          d += c2 >>> 16;
          hh[3] = ah3 = c2 & 65535 | d << 16;
          hl[3] = al3 = a & 65535 | b << 16;
          h = ah4;
          l = al4;
          a = l & 65535;
          b = l >>> 16;
          c2 = h & 65535;
          d = h >>> 16;
          h = hh[4];
          l = hl[4];
          a += l & 65535;
          b += l >>> 16;
          c2 += h & 65535;
          d += h >>> 16;
          b += a >>> 16;
          c2 += b >>> 16;
          d += c2 >>> 16;
          hh[4] = ah4 = c2 & 65535 | d << 16;
          hl[4] = al4 = a & 65535 | b << 16;
          h = ah5;
          l = al5;
          a = l & 65535;
          b = l >>> 16;
          c2 = h & 65535;
          d = h >>> 16;
          h = hh[5];
          l = hl[5];
          a += l & 65535;
          b += l >>> 16;
          c2 += h & 65535;
          d += h >>> 16;
          b += a >>> 16;
          c2 += b >>> 16;
          d += c2 >>> 16;
          hh[5] = ah5 = c2 & 65535 | d << 16;
          hl[5] = al5 = a & 65535 | b << 16;
          h = ah6;
          l = al6;
          a = l & 65535;
          b = l >>> 16;
          c2 = h & 65535;
          d = h >>> 16;
          h = hh[6];
          l = hl[6];
          a += l & 65535;
          b += l >>> 16;
          c2 += h & 65535;
          d += h >>> 16;
          b += a >>> 16;
          c2 += b >>> 16;
          d += c2 >>> 16;
          hh[6] = ah6 = c2 & 65535 | d << 16;
          hl[6] = al6 = a & 65535 | b << 16;
          h = ah7;
          l = al7;
          a = l & 65535;
          b = l >>> 16;
          c2 = h & 65535;
          d = h >>> 16;
          h = hh[7];
          l = hl[7];
          a += l & 65535;
          b += l >>> 16;
          c2 += h & 65535;
          d += h >>> 16;
          b += a >>> 16;
          c2 += b >>> 16;
          d += c2 >>> 16;
          hh[7] = ah7 = c2 & 65535 | d << 16;
          hl[7] = al7 = a & 65535 | b << 16;
          pos += 128;
          n -= 128;
        }
        return n;
      }
      function crypto_hash(out, m, n) {
        var hh = new Int32Array(8), hl = new Int32Array(8), x = new Uint8Array(256), i, b = n;
        hh[0] = 1779033703;
        hh[1] = 3144134277;
        hh[2] = 1013904242;
        hh[3] = 2773480762;
        hh[4] = 1359893119;
        hh[5] = 2600822924;
        hh[6] = 528734635;
        hh[7] = 1541459225;
        hl[0] = 4089235720;
        hl[1] = 2227873595;
        hl[2] = 4271175723;
        hl[3] = 1595750129;
        hl[4] = 2917565137;
        hl[5] = 725511199;
        hl[6] = 4215389547;
        hl[7] = 327033209;
        crypto_hashblocks_hl(hh, hl, m, n);
        n %= 128;
        for (i = 0; i < n; i++) x[i] = m[b - n + i];
        x[n] = 128;
        n = 256 - 128 * (n < 112 ? 1 : 0);
        x[n - 9] = 0;
        ts64(x, n - 8, b / 536870912 | 0, b << 3);
        crypto_hashblocks_hl(hh, hl, x, n);
        for (i = 0; i < 8; i++) ts64(out, 8 * i, hh[i], hl[i]);
        return 0;
      }
      function add(p, q) {
        var a = gf(), b = gf(), c2 = gf(), d = gf(), e = gf(), f = gf(), g = gf(), h = gf(), t = gf();
        Z(a, p[1], p[0]);
        Z(t, q[1], q[0]);
        M(a, a, t);
        A(b, p[0], p[1]);
        A(t, q[0], q[1]);
        M(b, b, t);
        M(c2, p[3], q[3]);
        M(c2, c2, D2);
        M(d, p[2], q[2]);
        A(d, d, d);
        Z(e, b, a);
        Z(f, d, c2);
        A(g, d, c2);
        A(h, b, a);
        M(p[0], e, f);
        M(p[1], h, g);
        M(p[2], g, f);
        M(p[3], e, h);
      }
      function cswap(p, q, b) {
        var i;
        for (i = 0; i < 4; i++) {
          sel25519(p[i], q[i], b);
        }
      }
      function pack(r, p) {
        var tx = gf(), ty = gf(), zi = gf();
        inv25519(zi, p[2]);
        M(tx, p[0], zi);
        M(ty, p[1], zi);
        pack25519(r, ty);
        r[31] ^= par25519(tx) << 7;
      }
      function scalarmult(p, q, s) {
        var b, i;
        set25519(p[0], gf0);
        set25519(p[1], gf1);
        set25519(p[2], gf1);
        set25519(p[3], gf0);
        for (i = 255; i >= 0; --i) {
          b = s[i / 8 | 0] >> (i & 7) & 1;
          cswap(p, q, b);
          add(q, p);
          add(p, p);
          cswap(p, q, b);
        }
      }
      function scalarbase(p, s) {
        var q = [gf(), gf(), gf(), gf()];
        set25519(q[0], X);
        set25519(q[1], Y);
        set25519(q[2], gf1);
        M(q[3], X, Y);
        scalarmult(p, q, s);
      }
      function crypto_sign_keypair(pk, sk, seeded) {
        var d = new Uint8Array(64);
        var p = [gf(), gf(), gf(), gf()];
        var i;
        if (!seeded) randombytes(sk, 32);
        crypto_hash(d, sk, 32);
        d[0] &= 248;
        d[31] &= 127;
        d[31] |= 64;
        scalarbase(p, d);
        pack(pk, p);
        for (i = 0; i < 32; i++) sk[i + 32] = pk[i];
        return 0;
      }
      var L = new Float64Array([237, 211, 245, 92, 26, 99, 18, 88, 214, 156, 247, 162, 222, 249, 222, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 16]);
      function modL(r, x) {
        var carry, i, j, k;
        for (i = 63; i >= 32; --i) {
          carry = 0;
          for (j = i - 32, k = i - 12; j < k; ++j) {
            x[j] += carry - 16 * x[i] * L[j - (i - 32)];
            carry = Math.floor((x[j] + 128) / 256);
            x[j] -= carry * 256;
          }
          x[j] += carry;
          x[i] = 0;
        }
        carry = 0;
        for (j = 0; j < 32; j++) {
          x[j] += carry - (x[31] >> 4) * L[j];
          carry = x[j] >> 8;
          x[j] &= 255;
        }
        for (j = 0; j < 32; j++) x[j] -= carry * L[j];
        for (i = 0; i < 32; i++) {
          x[i + 1] += x[i] >> 8;
          r[i] = x[i] & 255;
        }
      }
      function reduce(r) {
        var x = new Float64Array(64), i;
        for (i = 0; i < 64; i++) x[i] = r[i];
        for (i = 0; i < 64; i++) r[i] = 0;
        modL(r, x);
      }
      function crypto_sign(sm, m, n, sk) {
        var d = new Uint8Array(64), h = new Uint8Array(64), r = new Uint8Array(64);
        var i, j, x = new Float64Array(64);
        var p = [gf(), gf(), gf(), gf()];
        crypto_hash(d, sk, 32);
        d[0] &= 248;
        d[31] &= 127;
        d[31] |= 64;
        var smlen = n + 64;
        for (i = 0; i < n; i++) sm[64 + i] = m[i];
        for (i = 0; i < 32; i++) sm[32 + i] = d[32 + i];
        crypto_hash(r, sm.subarray(32), n + 32);
        reduce(r);
        scalarbase(p, r);
        pack(sm, p);
        for (i = 32; i < 64; i++) sm[i] = sk[i];
        crypto_hash(h, sm, n + 64);
        reduce(h);
        for (i = 0; i < 64; i++) x[i] = 0;
        for (i = 0; i < 32; i++) x[i] = r[i];
        for (i = 0; i < 32; i++) {
          for (j = 0; j < 32; j++) {
            x[i + j] += h[i] * d[j];
          }
        }
        modL(sm.subarray(32), x);
        return smlen;
      }
      function unpackneg(r, p) {
        var t = gf(), chk = gf(), num = gf(), den = gf(), den2 = gf(), den4 = gf(), den6 = gf();
        set25519(r[2], gf1);
        unpack25519(r[1], p);
        S(num, r[1]);
        M(den, num, D);
        Z(num, num, r[2]);
        A(den, r[2], den);
        S(den2, den);
        S(den4, den2);
        M(den6, den4, den2);
        M(t, den6, num);
        M(t, t, den);
        pow2523(t, t);
        M(t, t, num);
        M(t, t, den);
        M(t, t, den);
        M(r[0], t, den);
        S(chk, r[0]);
        M(chk, chk, den);
        if (neq25519(chk, num)) M(r[0], r[0], I);
        S(chk, r[0]);
        M(chk, chk, den);
        if (neq25519(chk, num)) return -1;
        if (par25519(r[0]) === p[31] >> 7) Z(r[0], gf0, r[0]);
        M(r[3], r[0], r[1]);
        return 0;
      }
      function crypto_sign_open(m, sm, n, pk) {
        var i;
        var t = new Uint8Array(32), h = new Uint8Array(64);
        var p = [gf(), gf(), gf(), gf()], q = [gf(), gf(), gf(), gf()];
        if (n < 64) return -1;
        if (unpackneg(q, pk)) return -1;
        for (i = 0; i < n; i++) m[i] = sm[i];
        for (i = 0; i < 32; i++) m[i + 32] = pk[i];
        crypto_hash(h, m, n);
        reduce(h);
        scalarmult(p, q, h);
        scalarbase(q, sm.subarray(32));
        add(p, q);
        pack(t, p);
        n -= 64;
        if (crypto_verify_32(sm, 0, t, 0)) {
          for (i = 0; i < n; i++) m[i] = 0;
          return -1;
        }
        for (i = 0; i < n; i++) m[i] = sm[i + 64];
        return n;
      }
      var crypto_secretbox_KEYBYTES = 32, crypto_secretbox_NONCEBYTES = 24, crypto_secretbox_ZEROBYTES = 32, crypto_secretbox_BOXZEROBYTES = 16, crypto_scalarmult_BYTES = 32, crypto_scalarmult_SCALARBYTES = 32, crypto_box_PUBLICKEYBYTES = 32, crypto_box_SECRETKEYBYTES = 32, crypto_box_BEFORENMBYTES = 32, crypto_box_NONCEBYTES = crypto_secretbox_NONCEBYTES, crypto_box_ZEROBYTES = crypto_secretbox_ZEROBYTES, crypto_box_BOXZEROBYTES = crypto_secretbox_BOXZEROBYTES, crypto_sign_BYTES = 64, crypto_sign_PUBLICKEYBYTES = 32, crypto_sign_SECRETKEYBYTES = 64, crypto_sign_SEEDBYTES = 32, crypto_hash_BYTES = 64;
      nacl5.lowlevel = {
        crypto_core_hsalsa20,
        crypto_stream_xor,
        crypto_stream,
        crypto_stream_salsa20_xor,
        crypto_stream_salsa20,
        crypto_onetimeauth,
        crypto_onetimeauth_verify,
        crypto_verify_16,
        crypto_verify_32,
        crypto_secretbox,
        crypto_secretbox_open,
        crypto_scalarmult,
        crypto_scalarmult_base,
        crypto_box_beforenm,
        crypto_box_afternm,
        crypto_box,
        crypto_box_open,
        crypto_box_keypair,
        crypto_hash,
        crypto_sign,
        crypto_sign_keypair,
        crypto_sign_open,
        crypto_secretbox_KEYBYTES,
        crypto_secretbox_NONCEBYTES,
        crypto_secretbox_ZEROBYTES,
        crypto_secretbox_BOXZEROBYTES,
        crypto_scalarmult_BYTES,
        crypto_scalarmult_SCALARBYTES,
        crypto_box_PUBLICKEYBYTES,
        crypto_box_SECRETKEYBYTES,
        crypto_box_BEFORENMBYTES,
        crypto_box_NONCEBYTES,
        crypto_box_ZEROBYTES,
        crypto_box_BOXZEROBYTES,
        crypto_sign_BYTES,
        crypto_sign_PUBLICKEYBYTES,
        crypto_sign_SECRETKEYBYTES,
        crypto_sign_SEEDBYTES,
        crypto_hash_BYTES,
        gf,
        D,
        L,
        pack25519,
        unpack25519,
        M,
        A,
        S,
        Z,
        pow2523,
        add,
        set25519,
        modL,
        scalarmult,
        scalarbase
      };
      function checkLengths(k, n) {
        if (k.length !== crypto_secretbox_KEYBYTES) throw new Error("bad key size");
        if (n.length !== crypto_secretbox_NONCEBYTES) throw new Error("bad nonce size");
      }
      function checkBoxLengths(pk, sk) {
        if (pk.length !== crypto_box_PUBLICKEYBYTES) throw new Error("bad public key size");
        if (sk.length !== crypto_box_SECRETKEYBYTES) throw new Error("bad secret key size");
      }
      function checkArrayTypes() {
        for (var i = 0; i < arguments.length; i++) {
          if (!(arguments[i] instanceof Uint8Array))
            throw new TypeError("unexpected type, use Uint8Array");
        }
      }
      function cleanup(arr) {
        for (var i = 0; i < arr.length; i++) arr[i] = 0;
      }
      nacl5.randomBytes = function(n) {
        var b = new Uint8Array(n);
        randombytes(b, n);
        return b;
      };
      nacl5.secretbox = function(msg, nonce, key) {
        checkArrayTypes(msg, nonce, key);
        checkLengths(key, nonce);
        var m = new Uint8Array(crypto_secretbox_ZEROBYTES + msg.length);
        var c2 = new Uint8Array(m.length);
        for (var i = 0; i < msg.length; i++) m[i + crypto_secretbox_ZEROBYTES] = msg[i];
        crypto_secretbox(c2, m, m.length, nonce, key);
        return c2.subarray(crypto_secretbox_BOXZEROBYTES);
      };
      nacl5.secretbox.open = function(box, nonce, key) {
        checkArrayTypes(box, nonce, key);
        checkLengths(key, nonce);
        var c2 = new Uint8Array(crypto_secretbox_BOXZEROBYTES + box.length);
        var m = new Uint8Array(c2.length);
        for (var i = 0; i < box.length; i++) c2[i + crypto_secretbox_BOXZEROBYTES] = box[i];
        if (c2.length < 32) return null;
        if (crypto_secretbox_open(m, c2, c2.length, nonce, key) !== 0) return null;
        return m.subarray(crypto_secretbox_ZEROBYTES);
      };
      nacl5.secretbox.keyLength = crypto_secretbox_KEYBYTES;
      nacl5.secretbox.nonceLength = crypto_secretbox_NONCEBYTES;
      nacl5.secretbox.overheadLength = crypto_secretbox_BOXZEROBYTES;
      nacl5.scalarMult = function(n, p) {
        checkArrayTypes(n, p);
        if (n.length !== crypto_scalarmult_SCALARBYTES) throw new Error("bad n size");
        if (p.length !== crypto_scalarmult_BYTES) throw new Error("bad p size");
        var q = new Uint8Array(crypto_scalarmult_BYTES);
        crypto_scalarmult(q, n, p);
        return q;
      };
      nacl5.scalarMult.base = function(n) {
        checkArrayTypes(n);
        if (n.length !== crypto_scalarmult_SCALARBYTES) throw new Error("bad n size");
        var q = new Uint8Array(crypto_scalarmult_BYTES);
        crypto_scalarmult_base(q, n);
        return q;
      };
      nacl5.scalarMult.scalarLength = crypto_scalarmult_SCALARBYTES;
      nacl5.scalarMult.groupElementLength = crypto_scalarmult_BYTES;
      nacl5.box = function(msg, nonce, publicKey, secretKey) {
        var k = nacl5.box.before(publicKey, secretKey);
        return nacl5.secretbox(msg, nonce, k);
      };
      nacl5.box.before = function(publicKey, secretKey) {
        checkArrayTypes(publicKey, secretKey);
        checkBoxLengths(publicKey, secretKey);
        var k = new Uint8Array(crypto_box_BEFORENMBYTES);
        crypto_box_beforenm(k, publicKey, secretKey);
        return k;
      };
      nacl5.box.after = nacl5.secretbox;
      nacl5.box.open = function(msg, nonce, publicKey, secretKey) {
        var k = nacl5.box.before(publicKey, secretKey);
        return nacl5.secretbox.open(msg, nonce, k);
      };
      nacl5.box.open.after = nacl5.secretbox.open;
      nacl5.box.keyPair = function() {
        var pk = new Uint8Array(crypto_box_PUBLICKEYBYTES);
        var sk = new Uint8Array(crypto_box_SECRETKEYBYTES);
        crypto_box_keypair(pk, sk);
        return { publicKey: pk, secretKey: sk };
      };
      nacl5.box.keyPair.fromSecretKey = function(secretKey) {
        checkArrayTypes(secretKey);
        if (secretKey.length !== crypto_box_SECRETKEYBYTES)
          throw new Error("bad secret key size");
        var pk = new Uint8Array(crypto_box_PUBLICKEYBYTES);
        crypto_scalarmult_base(pk, secretKey);
        return { publicKey: pk, secretKey: new Uint8Array(secretKey) };
      };
      nacl5.box.publicKeyLength = crypto_box_PUBLICKEYBYTES;
      nacl5.box.secretKeyLength = crypto_box_SECRETKEYBYTES;
      nacl5.box.sharedKeyLength = crypto_box_BEFORENMBYTES;
      nacl5.box.nonceLength = crypto_box_NONCEBYTES;
      nacl5.box.overheadLength = nacl5.secretbox.overheadLength;
      nacl5.sign = function(msg, secretKey) {
        checkArrayTypes(msg, secretKey);
        if (secretKey.length !== crypto_sign_SECRETKEYBYTES)
          throw new Error("bad secret key size");
        var signedMsg = new Uint8Array(crypto_sign_BYTES + msg.length);
        crypto_sign(signedMsg, msg, msg.length, secretKey);
        return signedMsg;
      };
      nacl5.sign.open = function(signedMsg, publicKey) {
        checkArrayTypes(signedMsg, publicKey);
        if (publicKey.length !== crypto_sign_PUBLICKEYBYTES)
          throw new Error("bad public key size");
        var tmp = new Uint8Array(signedMsg.length);
        var mlen = crypto_sign_open(tmp, signedMsg, signedMsg.length, publicKey);
        if (mlen < 0) return null;
        var m = new Uint8Array(mlen);
        for (var i = 0; i < m.length; i++) m[i] = tmp[i];
        return m;
      };
      nacl5.sign.detached = function(msg, secretKey) {
        var signedMsg = nacl5.sign(msg, secretKey);
        var sig = new Uint8Array(crypto_sign_BYTES);
        for (var i = 0; i < sig.length; i++) sig[i] = signedMsg[i];
        return sig;
      };
      nacl5.sign.detached.verify = function(msg, sig, publicKey) {
        checkArrayTypes(msg, sig, publicKey);
        if (sig.length !== crypto_sign_BYTES)
          throw new Error("bad signature size");
        if (publicKey.length !== crypto_sign_PUBLICKEYBYTES)
          throw new Error("bad public key size");
        var sm = new Uint8Array(crypto_sign_BYTES + msg.length);
        var m = new Uint8Array(crypto_sign_BYTES + msg.length);
        var i;
        for (i = 0; i < crypto_sign_BYTES; i++) sm[i] = sig[i];
        for (i = 0; i < msg.length; i++) sm[i + crypto_sign_BYTES] = msg[i];
        return crypto_sign_open(m, sm, sm.length, publicKey) >= 0;
      };
      nacl5.sign.keyPair = function() {
        var pk = new Uint8Array(crypto_sign_PUBLICKEYBYTES);
        var sk = new Uint8Array(crypto_sign_SECRETKEYBYTES);
        crypto_sign_keypair(pk, sk);
        return { publicKey: pk, secretKey: sk };
      };
      nacl5.sign.keyPair.fromSecretKey = function(secretKey) {
        checkArrayTypes(secretKey);
        if (secretKey.length !== crypto_sign_SECRETKEYBYTES)
          throw new Error("bad secret key size");
        var pk = new Uint8Array(crypto_sign_PUBLICKEYBYTES);
        for (var i = 0; i < pk.length; i++) pk[i] = secretKey[32 + i];
        return { publicKey: pk, secretKey: new Uint8Array(secretKey) };
      };
      nacl5.sign.keyPair.fromSeed = function(seed) {
        checkArrayTypes(seed);
        if (seed.length !== crypto_sign_SEEDBYTES)
          throw new Error("bad seed size");
        var pk = new Uint8Array(crypto_sign_PUBLICKEYBYTES);
        var sk = new Uint8Array(crypto_sign_SECRETKEYBYTES);
        for (var i = 0; i < 32; i++) sk[i] = seed[i];
        crypto_sign_keypair(pk, sk, true);
        return { publicKey: pk, secretKey: sk };
      };
      nacl5.sign.publicKeyLength = crypto_sign_PUBLICKEYBYTES;
      nacl5.sign.secretKeyLength = crypto_sign_SECRETKEYBYTES;
      nacl5.sign.seedLength = crypto_sign_SEEDBYTES;
      nacl5.sign.signatureLength = crypto_sign_BYTES;
      nacl5.hash = function(msg) {
        checkArrayTypes(msg);
        var h = new Uint8Array(crypto_hash_BYTES);
        crypto_hash(h, msg, msg.length);
        return h;
      };
      nacl5.hash.hashLength = crypto_hash_BYTES;
      nacl5.verify = function(x, y) {
        checkArrayTypes(x, y);
        if (x.length === 0 || y.length === 0) return false;
        if (x.length !== y.length) return false;
        return vn(x, 0, y, 0, x.length) === 0 ? true : false;
      };
      nacl5.setPRNG = function(fn) {
        randombytes = fn;
      };
      (function() {
        var crypto = typeof self !== "undefined" ? self.crypto || self.msCrypto : null;
        if (crypto && crypto.getRandomValues) {
          var QUOTA = 65536;
          nacl5.setPRNG(function(x, n) {
            var i, v = new Uint8Array(n);
            for (i = 0; i < n; i += QUOTA) {
              crypto.getRandomValues(v.subarray(i, i + Math.min(n - i, QUOTA)));
            }
            for (i = 0; i < n; i++) x[i] = v[i];
            cleanup(v);
          });
        } else if (typeof require !== "undefined") {
          crypto = require("crypto");
          if (crypto && crypto.randomBytes) {
            nacl5.setPRNG(function(x, n) {
              var i, v = crypto.randomBytes(n);
              for (i = 0; i < n; i++) x[i] = v[i];
              cleanup(v);
            });
          }
        }
      })();
    })(typeof module2 !== "undefined" && module2.exports ? module2.exports : self.nacl = self.nacl || {});
  }
});

// ../../../../../../../tmp/tmp.GtLNV5ABq3/phone.ts
var import_headless = __toESM(require_xterm_headless());

// src/shared/execution-host/execution-host.ts
var LOCAL_EXECUTION_HOST_ID = "local";
var LOCAL_PARSED_EXECUTION_HOST = Object.freeze({
  kind: "local",
  id: LOCAL_EXECUTION_HOST_ID
});

// src/shared/ai-vault/contracts/ai-vault-runtime-capabilities.ts
var AI_VAULT_CHAT_ROWS_CLIENT_CAPABILITY = "aiVault.chat-rows.v1";

// src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities.ts
var STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY = "agent-session.structured.registered-agents.v1";
var PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY = "agent-session.structured.pi-dialogs.v1";
var STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY = "agent-session.structured.hold.v1";
var AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY = "agent-session.coherent-model-catalog.v1";
var AGENT_SESSION_COMMANDS_ON_REQUEST_CAPABILITY = "agent-session.commands-on-request.v1";

// src/shared/agent-session/agent-session-attachment-upload-stream.ts
var ATTACHMENT_STREAM_FRAME_BYTES = 256 * 1024;
var ATTACHMENT_STREAM_WINDOW_FRAMES = 8;
var ATTACHMENT_STREAM_WINDOW_BYTES = ATTACHMENT_STREAM_WINDOW_FRAMES * ATTACHMENT_STREAM_FRAME_BYTES;

// src/shared/agent-session/background-tasks/agent-session-background-task-finished-runs-capability.ts
var AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY = "agent-session.background-task-finished-runs.v1";

// src/shared/agent-session/background-tasks/agent-session-background-task-child-views-capability.ts
var AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY = "agent-session.background-task-child-views.v1";

// src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities.ts
var AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY = "agentSession.create.message.v1";

// src/shared/agent-session/requests/agent-session-current-requests-capability.ts
var AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY = "agent-session.current-requests.v1";

// src/shared/agent-session/capabilities/agent-session-runtime-capabilities.ts
var AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY = "agent-session.session-boundary.v1";
var STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY = "agent-session.structured.v1";
var AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY = "agent-session.pending-send-result.v1";
var AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY = "agent-session.queued-image-cards.v1";
var CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY = "agent-session.structured.claude.v1";
var AGENT_SESSION_TURN_ITEM_CAPABILITY = "agent-session.turn-item.v1";
var AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY = "agent-session.background-task-stop.v1";
var AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY = "agent-session.background-task-row-stop.v1";

// src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities.ts
var SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY = "session-tabs.split-group-placement.v1";
var SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY = "session-tabs.close-intent.v1";
var SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY = "session-tabs.authoritative-inventory.v1";
var AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY = "agent-status.restored-unconfirmed.v1";

// src/shared/agent-launch/contracts/agent-launch-runtime-capability.ts
var AGENT_LAUNCH_RUNTIME_CAPABILITY = "agent.launch.v2";
var AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY = "agent.launch.unstarted-tab.v1";
var AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY = "agent.launch.tab-closed.v1";

// src/shared/agent-session/options/protocol/agent-session-optional-model-capability.ts
var AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY = "agent-session.options.optional-model.v1";

// src/shared/automations/automation-runtime-capabilities.ts
var AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY = "automation.owner-fencing.v1";
var AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY = "automation.create-idempotency.v1";
var AUTOMATION_RUNTIME_CLIENT_CAPABILITIES = [
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY
];
var AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY = "automations.chat-app-messages.v1";
var AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY = "automations.telegram-messages.v1";

// src/shared/workspace-attachments/workspace-attachment-capabilities.ts
var WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY = "worktree.linked-items.v1";
var WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY = "worktree.linked-items-delta.v1";
var WORKSPACE_ATTACHMENT_RUNTIME_CAPABILITIES = [
  WORKTREE_LINKED_ITEMS_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_ITEMS_DELTA_RUNTIME_CAPABILITY
];

// src/shared/sidebar-list/feed/sidebar-inputs-switch.ts
var ORCA_SIDEBAR_INPUTS_IS_MAIN = (
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  typeof ORCA_SIDEBAR_INPUTS !== "undefined" && ORCA_SIDEBAR_INPUTS === "main"
);

// src/shared/remote-runtime/protocol/worktree-runtime-capabilities.ts
var WORKTREE_RENAME_ERROR_DISMISS_RUNTIME_CAPABILITY = "worktree.rename-error-dismiss.v1";
var WORKTREE_AUTO_NAME_ACTIONS_RUNTIME_CAPABILITY = "worktree.auto-name-actions.v1";
var WORKTREE_OPEN_EXISTING_BRANCH_RUNTIME_CAPABILITY = "worktree.open-existing-branch.v1";
var WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY = "worktree.open-existing-branch.v2";
var WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY = "worktree.open-existing-branch.v2-request.v1";
var PROJECT_HOST_SETUP_RUNTIME_CAPABILITY = "project-host-setup.v1";
var PROJECT_FOLDER_LINK_RUNTIME_CAPABILITY = "project-host-setup.folder-link.v2";
var PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY = "project-host-setup.host-target.v1";
var WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY = "workspace-run-context.v1";
var WORKTREE_PROVISIONED_ROOT_RUNTIME_CAPABILITY = "worktree.provisioned-root.v1";
var WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY = "worktree.linked-work-item-context.v1";
var WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY = "worktree.github-pr-suppression.v1";
var REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY = "repo.search-qualified-refs.v1";
var REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY = "repo.search-canonical-refs.v1";
var FOLDER_WORKSPACE_PATH_STATUS_RUNTIME_CAPABILITY = "folder-workspace.path-status.v1";
var FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY = "folder-workspace.unique-id-mutation.v1";
var WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY = "worktree.create-idempotency.v1";
var WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY = "worktree.create-replay-only.v1";
var WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY = "worktree.create.host-owned-settings.v1";
var WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY = "worktree.remove-host-qualified.v1";
var WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY = "worktree.remove-branch-policy.v1";
var WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY = "worktree.remove-reply-before-caller-stop.v1";
var WORKTREE_ARCHIVE_FAILURE_BLOCKING_RUNTIME_CAPABILITY = "worktree.archive-failure-blocking.v1";
var WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY = "worktree.visibility-defaults.v1";
var WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY = "worktree.visibility-source-defaults.v1";
var WORKTREE_CLIENT_AUTOMATION_PROVENANCE_RUNTIME_CAPABILITY = "worktree.create.client-automation-provenance.v1";
var WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY = "worktree.create-agent-options.v1";
var WORKTREE_CROSS_STORE_LINEAGE_RUNTIME_CAPABILITY = "worktree.lineage.crossMachine";
var WORKTREE_SET_FOLDER_PARENT_RUNTIME_CAPABILITY = "worktree.set.folder-parent.v1";
var WORKSPACE_SELECTOR_FOLDER_MATCH_RUNTIME_CAPABILITY = "workspace-selector.folder-match.v1";
var WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY = "worktree.run-approved-setup.v1";
var WORKTREE_FOLDER_SETUP_RUNTIME_CAPABILITY = "worktree.folder-setup.v1";
var PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY = "projectGroup.folder-setup.v1";
var PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY = "projectGroup.folder-archive.v1";
var WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY = "worktree.create.member-selection.v1";
var WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY = "worktree.create.exact-name.v1";
var WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY = "worktree.rows-changed-event.v1";
var WORKTREE_RUNTIME_CAPABILITIES = [
  WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY,
  WORKTREE_RENAME_ERROR_DISMISS_RUNTIME_CAPABILITY,
  WORKTREE_AUTO_NAME_ACTIONS_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY,
  PROJECT_HOST_SETUP_RUNTIME_CAPABILITY,
  PROJECT_FOLDER_LINK_RUNTIME_CAPABILITY,
  PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY,
  WORKSPACE_RUN_CONTEXT_RUNTIME_CAPABILITY,
  WORKTREE_PROVISIONED_ROOT_RUNTIME_CAPABILITY,
  WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
  ...WORKSPACE_ATTACHMENT_RUNTIME_CAPABILITIES,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  FOLDER_WORKSPACE_PATH_STATUS_RUNTIME_CAPABILITY,
  FOLDER_WORKSPACE_UNIQUE_ID_MUTATION_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY,
  WORKTREE_ARCHIVE_FAILURE_BLOCKING_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_HOST_QUALIFIED_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_BRANCH_POLICY_RUNTIME_CAPABILITY,
  WORKTREE_REMOVE_REPLY_BEFORE_CALLER_STOP_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_CLIENT_AUTOMATION_PROVENANCE_RUNTIME_CAPABILITY,
  WORKTREE_CROSS_STORE_LINEAGE_RUNTIME_CAPABILITY,
  WORKTREE_SET_FOLDER_PARENT_RUNTIME_CAPABILITY,
  WORKSPACE_SELECTOR_FOLDER_MATCH_RUNTIME_CAPABILITY,
  WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY,
  WORKTREE_FOLDER_SETUP_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_SETUP_RUNTIME_CAPABILITY,
  PROJECT_GROUP_FOLDER_ARCHIVE_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_EXACT_NAME_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_MEMBER_SELECTION_RUNTIME_CAPABILITY,
  ...ORCA_SIDEBAR_INPUTS_IS_MAIN ? [] : [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY]
];

// src/shared/terminal/quick-commands/terminal-quick-command-capabilities.ts
var TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY = "terminal.quick-commands.v1";
var TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY = "terminal.quick-commands.long-prompts.v1";
var TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY = "terminal.quick-commands.large-lists.v1";
var TERMINAL_QUICK_COMMAND_RUNTIME_CAPABILITIES = [
  TERMINAL_QUICK_COMMANDS_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY,
  TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY
];

// src/shared/skills/capabilities/skill-install-capability.ts
var SKILL_INSTALL_RESULT_V2_CAPABILITY = "skills.install-result.v2";

// src/shared/bot-runtime-capabilities.ts
var BOTS_ITEM_WAITING_CAPABILITY = "bots.item-waiting.v1";
var BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY = "bots.persistent-needs-you.v1";
var ITEM_WAIT_ENDED_CAPABILITY = "items.wait-ended.v1";
var BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY = "bots.chat-tree-connector-origins.v1";
var BOTS_ITEM_REASSIGN_CAPABILITY = "bots.item-reassign.v1";

// src/shared/remote-runtime/pairing/device-key-capability.ts
var E2EE_V2_AES256GCM_RUNTIME_CAPABILITY = "pairing.e2ee-v2-aes256gcm.v1";

// src/shared/mobile-bridge/mobile-bridge-frame-bytes.ts
var MOBILE_BRIDGE_MAX_FRAME_BYTES = 640 * 1024;
var MOBILE_BRIDGE_MAX_REPLY_BYTES = 8 * 1024 * 1024;
var MOBILE_BRIDGE_EVENT_ENVELOPE_RESERVE_BYTES = 4 * 1024;
var MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES = MOBILE_BRIDGE_MAX_FRAME_BYTES - MOBILE_BRIDGE_EVENT_ENVELOPE_RESERVE_BYTES;

// src/shared/file-write/staged-file-save.ts
var STAGED_FILE_SAVE_METHODS = {
  begin: "files.saveBegin",
  chunk: "files.saveChunk",
  commit: "files.saveCommit",
  abort: "files.saveAbort"
};
var STAGED_FILE_UPLOAD_METHODS = {
  begin: "files.uploadBegin",
  chunk: STAGED_FILE_SAVE_METHODS.chunk,
  commit: "files.uploadCommit",
  abort: STAGED_FILE_SAVE_METHODS.abort
};
var STAGED_FILE_SAVE_CHUNK_BYTES = 384 * 1024;
var STAGED_FILE_SAVE_LIMITS = {
  // The largest file the editor opens from a remote host (PAGED_REMOTE_FILE_MAX_BYTES); uploads share it.
  maxBytesPerSave: 50 * 1024 * 1024,
  maxSavesPerConnection: 2,
  maxBytesPerConnection: 100 * 1024 * 1024,
  maxSavesPerHost: 8,
  // A save no chunk has touched for this long is dropped with its temp.
  idleMs: 2 * 60 * 1e3
};

// src/shared/file-write/file-bytes-write.ts
var FILE_BYTES_WRITE_CHUNK_BYTES = 384 * 1024;

// src/shared/agent-launch/installation/agent-cli-update.ts
var AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY = "agent-cli-update.finish-event.v1";

// src/shared/json-stream/node-bounded-json-stringify.ts
var JsonStringifyByteLimitError = class extends Error {
  constructor(observedBytes, maxBytes) {
    super(`JSON output exceeds ${maxBytes} bytes`);
    this.observedBytes = observedBytes;
    this.maxBytes = maxBytes;
    this.name = "JsonStringifyByteLimitError";
  }
  observedBytes;
  maxBytes;
};
function jsonStringBytes(value, remaining) {
  const minimum = value.length + 2;
  if (minimum > remaining) {
    return minimum;
  }
  let bytes = 2;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) {
      bytes += 2;
    } else if (code < 32) {
      bytes += 6;
    } else if (code <= 127) {
      bytes += 1;
    } else if (code <= 2047) {
      bytes += 2;
    } else if (code >= 55296 && code <= 56319) {
      const next = value.charCodeAt(index + 1);
      if (next >= 56320 && next <= 57343) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 6;
      }
    } else if (code >= 56320 && code <= 57343) {
      bytes += 6;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}
function normalizedJsonValue(value, container) {
  const tag = value !== null && typeof value === "object" ? Object.prototype.toString.call(value) : "";
  if (tag === "[object Number]" || tag === "[object String]" || tag === "[object Boolean]") {
    return value.valueOf();
  }
  if (value === void 0 || typeof value === "function" || typeof value === "symbol") {
    return Array.isArray(container) ? null : void 0;
  }
  return value;
}
function primitiveJsonBytes(value, remaining) {
  if (value === null) {
    return 4;
  }
  if (typeof value === "string") {
    return jsonStringBytes(value, remaining);
  }
  if (typeof value === "boolean") {
    return value ? 4 : 5;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value).length : 4;
  }
  return null;
}
function rawJsonBytes(value) {
  const isRawJSON = JSON.isRawJSON;
  if (!isRawJSON?.(value)) {
    return null;
  }
  const rawJSON = value.rawJSON;
  return typeof rawJSON === "string" ? Buffer.byteLength(rawJSON, "utf8") : null;
}
function normalizedJsonIndent(space) {
  if (typeof space === "number") {
    const width = Number.isNaN(space) || space <= 0 ? 0 : Math.min(10, Math.trunc(space));
    return " ".repeat(width);
  }
  return typeof space === "string" ? space.slice(0, 10) : "";
}
function stringifyJsonWithinByteLimit(value, maxBytes, space) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("JSON byte limit must be a non-negative safe integer");
  }
  let bytes = 0;
  let root = true;
  const emittedProperties = /* @__PURE__ */ new WeakMap();
  const containerDepths = /* @__PURE__ */ new WeakMap();
  const indent = normalizedJsonIndent(space);
  const indentBytes = Buffer.byteLength(indent, "utf8");
  const addBytes = (count) => {
    bytes += count;
    if (bytes > maxBytes) {
      throw new JsonStringifyByteLimitError(bytes, maxBytes);
    }
  };
  const serialized = JSON.stringify(
    value,
    function(key, rawValue) {
      const normalized = normalizedJsonValue(rawValue, this);
      const isRoot = root;
      root = false;
      if (normalized === void 0) {
        return void 0;
      }
      if (!isRoot) {
        const emitted = emittedProperties.get(this) ?? 0;
        const parentDepth = containerDepths.get(this) ?? 0;
        if (indentBytes > 0) {
          if (emitted === 0) {
            addBytes(2 + indentBytes * (parentDepth * 2 + 1));
          } else {
            addBytes(2 + indentBytes * (parentDepth + 1));
          }
        } else if (emitted > 0) {
          addBytes(1);
        }
        if (!Array.isArray(this)) {
          const separatorBytes = indentBytes > 0 ? 2 : 1;
          addBytes(jsonStringBytes(key, maxBytes - bytes - separatorBytes) + separatorBytes);
        }
        emittedProperties.set(this, emitted + 1);
      }
      const encodedBytes = rawJsonBytes(normalized) ?? primitiveJsonBytes(normalized, maxBytes - bytes);
      if (encodedBytes !== null) {
        addBytes(encodedBytes);
      } else if (normalized !== null && typeof normalized === "object") {
        addBytes(2);
        emittedProperties.set(normalized, 0);
        const parentDepth = isRoot ? -1 : containerDepths.get(this) ?? 0;
        containerDepths.set(normalized, parentDepth + 1);
      }
      return normalized;
    },
    space
  );
  if (serialized === void 0) {
    throw new TypeError("JSON value is not serializable");
  }
  const actualBytes = Buffer.byteLength(serialized, "utf8");
  if (actualBytes > maxBytes) {
    throw new JsonStringifyByteLimitError(actualBytes, maxBytes);
  }
  return { serialized, byteLength: actualBytes };
}

// src/shared/remote-runtime/remote-runtime-client-error.ts
var RemoteRuntimeClientError = class extends Error {
  code;
  /** Structured recovery data must survive the WebSocket adapter unchanged. */
  data;
  pairingStage;
  closeCode;
  constructor(code, message, details) {
    super(message);
    this.name = "RemoteRuntimeClientError";
    this.code = code;
    this.data = details?.data;
    this.pairingStage = details?.pairingStage;
    this.closeCode = details?.closeCode;
  }
};

// src/shared/errors/error-message.ts
function errorMessage(error2) {
  return error2 instanceof Error ? error2.message : String(error2);
}

// src/shared/remote-runtime/remote-runtime-memory-limits.ts
var REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES = 4 * 1024 * 1024;
var REMOTE_RUNTIME_MAX_INBOUND_FRAME_BYTES = 1024 * 1024;
var REMOTE_RUNTIME_MAX_SEALING_OVERHEAD_BYTES = 128;
var REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES = Math.floor(REMOTE_RUNTIME_MAX_INBOUND_FRAME_BYTES / 4) * 3 - REMOTE_RUNTIME_MAX_SEALING_OVERHEAD_BYTES;
var REMOTE_RUNTIME_MAX_FILE_WRITE_CONTENT_BYTES = 720 * 1024;
var REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES = 8 * 1024 * 1024 + 64;
var REMOTE_RUNTIME_MAX_SUBSCRIPTIONS = 256;
var REMOTE_RUNTIME_MAX_SUBSCRIPTION_PARAM_BYTES = 1024 * 1024;
var REMOTE_RUNTIME_MAX_RETAINED_SUBSCRIPTION_BYTES = 16 * 1024 * 1024;
var REMOTE_RUNTIME_MAX_PENDING_REQUESTS = 256;
var REMOTE_RUNTIME_MAX_PENDING_RPC_BYTES = 32 * 1024 * 1024;
var REMOTE_RUNTIME_MAX_PROCESS_PENDING_REQUESTS = REMOTE_RUNTIME_MAX_PENDING_REQUESTS * 2;
var REMOTE_RUNTIME_MAX_PROCESS_PENDING_RPC_BYTES = REMOTE_RUNTIME_MAX_PENDING_RPC_BYTES * 2;
var REMOTE_RUNTIME_MAX_READY_WAITERS = REMOTE_RUNTIME_MAX_PENDING_REQUESTS + REMOTE_RUNTIME_MAX_SUBSCRIPTIONS;
var REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES = 8 * 1024 * 1024;
var REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES = 82;
var REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_PAYLOAD_BYTES = REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES - REMOTE_RUNTIME_E2EE_V2_FRAME_OVERHEAD_BYTES;
function serializeRemoteRuntimePayload(value, maxBytes = REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES) {
  try {
    return stringifyJsonWithinByteLimit(value, maxBytes).serialized;
  } catch (error2) {
    if (error2 instanceof JsonStringifyByteLimitError) {
      throw new RemoteRuntimeClientError(
        "invalid_argument",
        `Remote runtime JSON payload exceeds ${maxBytes} bytes.`
      );
    }
    const message = errorMessage(error2);
    throw new RemoteRuntimeClientError(
      "invalid_argument",
      `Remote runtime JSON payload could not be serialized: ${message}`
    );
  }
}
function isRemoteRuntimeBinaryFrameWithinLimit(bytes) {
  return bytes.byteLength <= REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_PAYLOAD_BYTES;
}

// src/shared/remote-runtime/protocol/runtime-binary-channel.ts
var BINARY_CHANNEL_HEADER_BYTES = 8;
var MAX_CLIENT_CHANNEL_PAYLOAD_BYTES = REMOTE_RUNTIME_MAX_INBOUND_FRAME_BYTES - REMOTE_RUNTIME_MAX_SEALING_OVERHEAD_BYTES - BINARY_CHANNEL_HEADER_BYTES;
var MAX_HOST_CHANNEL_PAYLOAD_BYTES = REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_PAYLOAD_BYTES - BINARY_CHANNEL_HEADER_BYTES;

// src/shared/app-lifecycle/presence/desktop-client-presence.ts
var NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY = "notifications.desktop-presence.v1";
var DESKTOP_PRESENCE_REPORT_INTERVAL_MS = 3e4;
var DESKTOP_PRESENCE_TTL_MS = 3 * DESKTOP_PRESENCE_REPORT_INTERVAL_MS;

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/util.js
var util_exports = {};
__export(util_exports, {
  BIGINT_FORMAT_RANGES: () => BIGINT_FORMAT_RANGES,
  CONSTANT_CATCH: () => CONSTANT_CATCH,
  Class: () => Class,
  NUMBER_FORMAT_RANGES: () => NUMBER_FORMAT_RANGES,
  aborted: () => aborted,
  allowsEval: () => allowsEval,
  assert: () => assert,
  assertEqual: () => assertEqual,
  assertIs: () => assertIs,
  assertNever: () => assertNever,
  assertNotEqual: () => assertNotEqual,
  assignProp: () => assignProp,
  attachSchema: () => attachSchema,
  base64ToUint8Array: () => base64ToUint8Array,
  base64urlToUint8Array: () => base64urlToUint8Array,
  cached: () => cached,
  captureStackTrace: () => captureStackTrace,
  cleanEnum: () => cleanEnum,
  cleanRegex: () => cleanRegex,
  clone: () => clone,
  cloneDef: () => cloneDef,
  codePointLength: () => codePointLength,
  constantCatch: () => constantCatch,
  createTransparentProxy: () => createTransparentProxy,
  defineLazy: () => defineLazy,
  defineLazyInternal: () => defineLazyInternal,
  derived: () => derived,
  esc: () => esc,
  escapeRegex: () => escapeRegex,
  explicitlyAborted: () => explicitlyAborted,
  extend: () => extend,
  finalizeIssue: () => finalizeIssue,
  floatSafeRemainder: () => floatSafeRemainder,
  getElementAtPath: () => getElementAtPath,
  getEnumValues: () => getEnumValues,
  getLengthableOrigin: () => getLengthableOrigin,
  getParsedType: () => getParsedType,
  getSizableOrigin: () => getSizableOrigin,
  hexToUint8Array: () => hexToUint8Array,
  hide: () => hide,
  installLazyProp: () => installLazyProp,
  isObject: () => isObject,
  isPlainObject: () => isPlainObject,
  issue: () => issue,
  joinValues: () => joinValues,
  jsonStringifyReplacer: () => jsonStringifyReplacer,
  members: () => members,
  merge: () => merge,
  mergeDefs: () => mergeDefs,
  normalizeParams: () => normalizeParams,
  nullish: () => nullish,
  numKeys: () => numKeys,
  objectClone: () => objectClone,
  omit: () => omit,
  optionalKeys: () => optionalKeys,
  own: () => own,
  parsedType: () => parsedType,
  partial: () => partial,
  pick: () => pick,
  prefixIssues: () => prefixIssues,
  primitiveTypes: () => primitiveTypes,
  promiseAllObject: () => promiseAllObject,
  propertyKeyTypes: () => propertyKeyTypes,
  randomString: () => randomString,
  rawShape: () => rawShape,
  required: () => required,
  safeExtend: () => safeExtend,
  shallowClone: () => shallowClone,
  sizeCaps: () => sizeCaps,
  slugify: () => slugify,
  stringifyPrimitive: () => stringifyPrimitive,
  toZod: () => toZod,
  uint8ArrayToBase64: () => uint8ArrayToBase64,
  uint8ArrayToBase64url: () => uint8ArrayToBase64url,
  uint8ArrayToHex: () => uint8ArrayToHex,
  unwrapMessage: () => unwrapMessage
});
function assertEqual(val) {
  return val;
}
function assertNotEqual(val) {
  return val;
}
function toZod() {
  return (schema) => schema;
}
function assertIs(_arg) {
}
function assertNever(_x) {
  throw new Error("Unexpected value in exhaustive check");
}
function assert(_) {
}
function getEnumValues(entries) {
  const numericValues = Object.values(entries).filter((v) => typeof v === "number");
  const values = Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
  return values;
}
function joinValues(array2, separator = "|") {
  return array2.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
  if (typeof value === "bigint")
    return value.toString();
  return value;
}
var Cached = class {
  constructor(getter) {
    this._getter = getter;
    this._value = void 0;
  }
  get value() {
    const getter = this._getter;
    if (getter !== void 0) {
      this._value = getter();
      this._getter = void 0;
    }
    return this._value;
  }
};
function cached(getter) {
  return new Cached(getter);
}
function nullish(input) {
  return input === null || input === void 0;
}
function cleanRegex(source) {
  const start = source.startsWith("^") ? 1 : 0;
  const end = source.endsWith("$") ? source.length - 1 : source.length;
  return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
  const ratio = val / step;
  const roundedRatio = Math.round(ratio);
  const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1);
  if (Math.abs(ratio - roundedRatio) < tolerance)
    return 0;
  return ratio - roundedRatio;
}
var EVALUATING = /* @__PURE__ */ Symbol("evaluating");
function defineLazy(object2, key, getter) {
  let value = void 0;
  Object.defineProperty(object2, key, {
    get() {
      if (value === EVALUATING) {
        return void 0;
      }
      if (value === void 0) {
        value = EVALUATING;
        value = getter();
      }
      return value;
    },
    set(v) {
      Object.defineProperty(object2, key, {
        value: v
        // configurable: true,
      });
    },
    configurable: true
  });
}
function objectClone(obj) {
  return Object.create(Object.getPrototypeOf(obj), Object.getOwnPropertyDescriptors(obj));
}
function assignProp(target, prop, value) {
  Object.defineProperty(target, prop, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
function rawShape(def) {
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  return desc?.get ? desc.get.raw : desc?.value;
}
function sourceShape(schema) {
  return rawShape(schema._zod.def) ?? schema._zod.def.shape;
}
function deferProp(target, key, getter) {
  Object.defineProperty(target, key, {
    get() {
      const value = getter();
      assignProp(this, key, value);
      return value;
    },
    enumerable: true,
    configurable: true
  });
}
function putProp(target, key, value) {
  if (key in target)
    assignProp(target, key, value);
  else
    target[key] = value;
}
function mirrorShape(target, source, keys, wrap) {
  const raw = sourceShape(source);
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (!desc.enumerable)
      continue;
    if (desc.get) {
      deferProp(target, key, () => {
        const value = source._zod.def.shape[key];
        return wrap ? wrap(value, key) : value;
      });
    } else
      putProp(target, key, wrap ? wrap(desc.value, key) : desc.value);
  }
}
function mirrorProps(target, source) {
  for (const key of Reflect.ownKeys(source)) {
    const desc = Object.getOwnPropertyDescriptor(source, key);
    if (!desc.enumerable)
      continue;
    if (desc.get)
      deferProp(target, key, () => source[key]);
    else
      putProp(target, key, desc.value);
  }
}
function mergeDefs(...defs) {
  const mergedDescriptors = {};
  for (const def of defs) {
    const descriptors = Object.getOwnPropertyDescriptors(def);
    Object.assign(mergedDescriptors, descriptors);
  }
  return Object.defineProperties({}, mergedDescriptors);
}
function cloneDef(schema) {
  return mergeDefs(schema._zod.def);
}
function getElementAtPath(obj, path) {
  if (!path)
    return obj;
  return path.reduce((acc, key) => acc?.[key], obj);
}
function promiseAllObject(promisesObj) {
  const keys = Object.keys(promisesObj);
  const promises = keys.map((key) => promisesObj[key]);
  return Promise.all(promises).then((results) => {
    const resolvedObj = {};
    for (let i = 0; i < keys.length; i++) {
      resolvedObj[keys[i]] = results[i];
    }
    return resolvedObj;
  });
}
function randomString(length = 10) {
  const chars = "abcdefghijklmnopqrstuvwxyz";
  let str = "";
  for (let i = 0; i < length; i++) {
    str += chars[Math.floor(Math.random() * chars.length)];
  }
  return str;
}
function esc(str) {
  return JSON.stringify(str);
}
function slugify(input) {
  return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
var captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {
};
function isObject(data) {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}
var allowsEval = /* @__PURE__ */ cached(() => {
  if (globalConfig.jitless) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) {
    return false;
  }
  try {
    const F = Function;
    new F("");
    return true;
  } catch (_) {
    return false;
  }
});
function isPlainObject(o) {
  if (isObject(o) === false)
    return false;
  const ctor = o.constructor;
  if (ctor === void 0)
    return true;
  if (typeof ctor !== "function")
    return true;
  const prot = ctor.prototype;
  if (isObject(prot) === false)
    return false;
  if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) {
    return false;
  }
  return true;
}
function shallowClone(o) {
  if (isPlainObject(o))
    return { ...o };
  if (Array.isArray(o))
    return [...o];
  if (o instanceof Map)
    return new Map(o);
  if (o instanceof Set)
    return new Set(o);
  return o;
}
function numKeys(data) {
  let keyCount = 0;
  for (const key in data) {
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      keyCount++;
    }
  }
  return keyCount;
}
var getParsedType = (data) => {
  const t = typeof data;
  switch (t) {
    case "undefined":
      return "undefined";
    case "string":
      return "string";
    case "number":
      return Number.isNaN(data) ? "nan" : "number";
    case "boolean":
      return "boolean";
    case "function":
      return "function";
    case "bigint":
      return "bigint";
    case "symbol":
      return "symbol";
    case "object":
      if (Array.isArray(data)) {
        return "array";
      }
      if (data === null) {
        return "null";
      }
      if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
        return "promise";
      }
      if (typeof Map !== "undefined" && data instanceof Map) {
        return "map";
      }
      if (typeof Set !== "undefined" && data instanceof Set) {
        return "set";
      }
      if (typeof Date !== "undefined" && data instanceof Date) {
        return "date";
      }
      if (typeof File !== "undefined" && data instanceof File) {
        return "file";
      }
      return "object";
    default:
      throw new Error(`Unknown data type: ${t}`);
  }
};
var propertyKeyTypes = /* @__PURE__ */ new Set(["string", "number", "symbol"]);
var primitiveTypes = /* @__PURE__ */ new Set([
  "string",
  "number",
  "bigint",
  "boolean",
  "symbol",
  "undefined"
]);
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
  const cl = new inst._zod.constr(def ?? inst._zod.def);
  if (!def || params?.parent)
    cl._zod.parent = inst;
  return cl;
}
function normalizeParams(_params) {
  const params = _params;
  if (!params)
    return {};
  if (typeof params === "string")
    return { error: () => params };
  if (params?.message !== void 0) {
    if (params?.error !== void 0)
      throw new Error("Cannot specify both `message` and `error` params");
    params.error = params.message;
  }
  delete params.message;
  if (typeof params.error === "string")
    return { ...params, error: () => params.error };
  return params;
}
function createTransparentProxy(getter) {
  let target;
  return new Proxy({}, {
    get(_, prop, receiver) {
      target ?? (target = getter());
      return Reflect.get(target, prop, receiver);
    },
    set(_, prop, value, receiver) {
      target ?? (target = getter());
      return Reflect.set(target, prop, value, receiver);
    },
    has(_, prop) {
      target ?? (target = getter());
      return Reflect.has(target, prop);
    },
    deleteProperty(_, prop) {
      target ?? (target = getter());
      return Reflect.deleteProperty(target, prop);
    },
    ownKeys(_) {
      target ?? (target = getter());
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(_, prop) {
      target ?? (target = getter());
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    defineProperty(_, prop, descriptor) {
      target ?? (target = getter());
      return Reflect.defineProperty(target, prop, descriptor);
    }
  });
}
function stringifyPrimitive(value) {
  if (typeof value === "bigint")
    return value.toString() + "n";
  if (typeof value === "string")
    return `"${value}"`;
  return `${value}`;
}
function optionalKeys(shape) {
  return Object.keys(shape).filter((k) => {
    return shape[k]._zod.optin !== void 0 && shape[k]._zod.optout === "optional";
  });
}
var NUMBER_FORMAT_RANGES = /* @__PURE__ */ (() => ({
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-34028234663852886e22, 34028234663852886e22],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
var BIGINT_FORMAT_RANGES = {
  int64: [/* @__PURE__ */ BigInt("-9223372036854775808"), /* @__PURE__ */ BigInt("9223372036854775807")],
  uint64: [/* @__PURE__ */ BigInt(0), /* @__PURE__ */ BigInt("18446744073709551615")]
};
function pick(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".pick() cannot be used on object schemas containing refinements");
  }
  const newShape = {};
  mirrorShape(newShape, schema, maskedKeys(schema, mask));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function maskedKeys(schema, mask) {
  const raw = sourceShape(schema);
  const keys = [];
  for (const key of Reflect.ownKeys(mask)) {
    if (!Object.getOwnPropertyDescriptor(raw, key)?.enumerable) {
      throw new Error(`Unrecognized key: "${String(key)}"`);
    }
    if (mask[key])
      keys.push(key);
  }
  return keys;
}
function omit(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".omit() cannot be used on object schemas containing refinements");
  }
  const omitted = new Set(maskedKeys(schema, mask));
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)).filter((key) => !omitted.has(key)));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function extend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to extend: expected a plain object");
  }
  const checks = schema._zod.def.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    const existingShape = sourceShape(schema);
    for (const key of Reflect.ownKeys(shape)) {
      if (Object.getOwnPropertyDescriptor(existingShape, key) !== void 0) {
        throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
      }
    }
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function extended(schema, shape) {
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)));
  mirrorProps(newShape, shape);
  return newShape;
}
function safeExtend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to safeExtend: expected a plain object");
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function merge(a, b) {
  if (!b?._zod?.def) {
    throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
  }
  if (a._zod.def.checks?.length) {
    throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
  }
  const newShape = {};
  mirrorShape(newShape, a, Reflect.ownKeys(sourceShape(a)));
  mirrorShape(newShape, b, Reflect.ownKeys(sourceShape(b)));
  const def = mergeDefs(a._zod.def, {
    shape: newShape,
    get catchall() {
      return b._zod.def.catchall;
    },
    checks: b._zod.def.checks ?? []
  });
  return clone(a, def);
}
function partial(Class2, schema, mask, name = "partial") {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(`.${name}() cannot be used on object schemas containing refinements`);
  }
  const selected = mask ? new Set(maskedKeys(schema, mask)) : void 0;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), Class2 && ((value, key) => selected && !selected.has(key) ? value : new Class2({ type: "optional", innerType: value })));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape, checks: [] }));
}
function required(Class2, schema, mask) {
  const selected = mask ? new Set(maskedKeys(schema, mask)) : void 0;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), (value, key) => (
    // overwrite with non-optional
    selected && !selected.has(key) ? value : new Class2({ type: "nonoptional", innerType: value })
  ));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape }));
}
function aborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex; i < x.issues.length; i++) {
    if (x.issues[i]?.continue !== true) {
      return true;
    }
  }
  return false;
}
function explicitlyAborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex; i < x.issues.length; i++) {
    if (x.issues[i]?.continue === false) {
      return true;
    }
  }
  return false;
}
function prefixIssues(path, issues) {
  return issues.map((iss) => {
    var _a3;
    (_a3 = iss).path ?? (_a3.path = []);
    iss.path.unshift(path);
    return iss;
  });
}
function unwrapMessage(message) {
  return typeof message === "string" ? message : message?.message;
}
function sizeCaps(defChecks) {
  const caps = [];
  for (const ch of defChecks ?? []) {
    const d = ch._zod.def;
    if (!/_(length|size)$|_equals$/.test(d.check))
      break;
    const max = d.maximum ?? d.length ?? d.size;
    if (max >= 0)
      caps.push([max, ch]);
  }
  return caps;
}
function attachSchema(issues, start, inst) {
  var _a3;
  for (let i = start; i < issues.length; i++) {
    (_a3 = issues[i]).schema ?? (_a3.schema = inst);
  }
}
function finalizeIssue(iss, ctx, config2) {
  var _a3;
  const traits = iss.inst?._zod?.traits;
  if (traits?.has("$ZodType")) {
    if (traits.has("$ZodCheck"))
      (_a3 = iss).schema ?? (_a3.schema = iss.inst);
    else
      iss.schema = iss.inst;
  }
  const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : void 0;
  const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config2.customError?.(iss)) ?? unwrapMessage(config2.localeError?.(iss)) ?? "Invalid input";
  const full = {};
  for (const k of Object.keys(iss)) {
    if (k === "inst" || k === "schema" || k === "continue" || k === "input" || k === "__proto__")
      continue;
    full[k] = iss[k];
  }
  full.path ?? (full.path = []);
  full.message = message;
  if (ctx?.reportInput) {
    full.input = iss.input;
  }
  return full;
}
function getSizableOrigin(input) {
  if (input instanceof Set)
    return "set";
  if (input instanceof Map)
    return "map";
  if (input instanceof File)
    return "file";
  return "unknown";
}
var highSurrogate = /[\uD800-\uDBFF]/;
function codePointLength(str) {
  const units = str.length;
  if (!highSurrogate.test(str))
    return units;
  let count = units;
  for (let i = 0; i < units - 1; i++) {
    if ((str.charCodeAt(i) & 64512) === 55296 && (str.charCodeAt(i + 1) & 64512) === 56320) {
      count--;
      i++;
    }
  }
  return count;
}
function getLengthableOrigin(input) {
  if (Array.isArray(input))
    return "array";
  if (typeof input === "string")
    return "string";
  return "unknown";
}
function parsedType(data) {
  const t = typeof data;
  switch (t) {
    case "number": {
      return Number.isNaN(data) ? "nan" : "number";
    }
    case "object": {
      if (data === null) {
        return "null";
      }
      if (Array.isArray(data)) {
        return "array";
      }
      const obj = data;
      if (obj && Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) {
        return obj.constructor.name;
      }
    }
  }
  return t;
}
function issue(...args) {
  const [iss, input, inst] = args;
  if (typeof iss === "string") {
    return {
      message: iss,
      code: "custom",
      input,
      inst
    };
  }
  return { ...iss };
}
function cleanEnum(obj) {
  return Object.entries(obj).filter(([k, _]) => {
    return Number.isNaN(Number.parseInt(k, 10));
  }).map((el) => el[1]);
}
function base64ToUint8Array(base642) {
  const binaryString = atob(base642);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}
function uint8ArrayToBase64(bytes) {
  let binaryString = "";
  for (let i = 0; i < bytes.length; i++) {
    binaryString += String.fromCharCode(bytes[i]);
  }
  return btoa(binaryString);
}
function base64urlToUint8Array(base64url2) {
  const base642 = base64url2.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - base642.length % 4) % 4);
  return base64ToUint8Array(base642 + padding);
}
function uint8ArrayToBase64url(bytes) {
  return uint8ArrayToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
function hexToUint8Array(hex) {
  const cleanHex = hex.replace(/^0x/, "");
  if (cleanHex.length % 2 !== 0) {
    throw new Error("Invalid hex string length");
  }
  const bytes = new Uint8Array(cleanHex.length / 2);
  for (let i = 0; i < cleanHex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(cleanHex.slice(i, i + 2), 16);
  }
  return bytes;
}
function uint8ArrayToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
var Class = class {
  constructor(..._args) {
  }
};
function members(proto, table) {
  for (const key in table) {
    const desc = Object.getOwnPropertyDescriptor(table, key);
    if (desc.get)
      Object.defineProperty(proto, key, { ...desc, enumerable: false });
    else
      defineBound(proto, key, desc.value);
  }
}
function own(inst, key, value, enumerable = true) {
  Object.defineProperty(inst, key, { configurable: true, writable: true, enumerable, value });
  return value;
}
function hide(inst, key, value) {
  return own(inst, key, value, false);
}
// @__NO_SIDE_EFFECTS__
function derived(computes, table) {
  for (const key in computes) {
    const compute = computes[key];
    Object.defineProperty(table, key, {
      configurable: true,
      enumerable: true,
      get() {
        return own(this, key, compute(this));
      },
      set(value) {
        own(this, key, value);
      }
    });
  }
  return table;
}
function defineBound(proto, key, fn) {
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      return this == null ? fn : own(this, key, fn.bind(this));
    },
    set(value) {
      own(this, key, value);
    }
  });
}
function claim(inst, sentinel) {
  const proto = Object.getPrototypeOf(inst);
  return sentinel in proto ? void 0 : proto;
}
var installing;
var broke = false;
var breaker = {
  configurable: true,
  get() {
    broke = true;
    return void 0;
  }
};
function defineLazyInternal(inst, key, compute) {
  const proto = Object.getPrototypeOf(inst._zod);
  if (key in proto && installing !== inst._zod) {
    installing = void 0;
    return;
  }
  installing = inst._zod;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      Object.defineProperty(this, key, breaker);
      const outer = broke;
      broke = false;
      try {
        const value = compute(this);
        if (broke)
          delete this[key];
        else
          Object.defineProperty(this, key, { configurable: true, writable: true, value });
        broke = broke || outer;
        return value;
      } catch (err) {
        delete this[key];
        broke = broke || outer;
        throw err;
      }
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, value });
    }
  });
}
function installLazyProp(inst, key, make, enumerable) {
  const proto = claim(inst, key);
  if (!proto)
    return;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      const desc = { configurable: true, writable: true, enumerable, value: void 0 };
      Object.defineProperty(this, key, desc);
      desc.value = make(this);
      Object.defineProperty(this, key, desc);
      return desc.value;
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, enumerable, value });
    }
  });
}
var CONSTANT_CATCH = "~constantCatch";
function constantCatch(value) {
  const fn = () => value;
  fn[CONSTANT_CATCH] = true;
  return fn;
}

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/core.js
var _a;
var _zodDesc = { value: void 0, enumerable: false };
var _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
  const E = _E;
  if (E) {
    const saved = E.stackTraceLimit;
    if (typeof saved === "number") {
      try {
        E.stackTraceLimit = 0;
      } catch {
        _E = null;
        return new Definition();
      }
      try {
        return new Definition();
      } finally {
        E.stackTraceLimit = saved;
      }
    }
  }
  return new Definition();
}
// @__NO_SIDE_EFFECTS__
function $constructor(name, initializer3, proto, params) {
  const zodProto = {};
  function Internals(def) {
    this.def = def;
    this.constr = _;
    this.traits = /* @__PURE__ */ new Set();
  }
  Internals.prototype = zodProto;
  const protoMembers = proto;
  const initialized2 = protoMembers && /* @__PURE__ */ new WeakSet();
  function init2(inst, def) {
    if (!inst._zod) {
      _zodDesc.value = new Internals(def);
      try {
        Object.defineProperty(inst, "_zod", _zodDesc);
      } finally {
        _zodDesc.value = void 0;
      }
    } else if (inst._zod.traits.has(name)) {
      return;
    }
    inst._zod.traits.add(name);
    initializer3(inst, def);
    if (initialized2) {
      const own2 = Object.getPrototypeOf(inst);
      const ctorProto = inst._zod.constr.prototype;
      let up = own2;
      while (up && up !== ctorProto)
        up = Object.getPrototypeOf(up);
      const target = up ?? own2;
      if (!initialized2.has(target)) {
        initialized2.add(target);
        members(target, protoMembers);
      }
    }
    const proto2 = _.prototype;
    for (const k in proto2) {
      if (!Object.prototype.hasOwnProperty.call(proto2, k))
        continue;
      if (!(k in inst)) {
        inst[k] = proto2[k].bind(inst);
      }
    }
  }
  const Parent = params?.Parent ?? Object;
  class Definition extends Parent {
  }
  Object.defineProperty(Definition, "name", { value: name });
  function _(def) {
    const inst = params?.Parent ? newError(Definition) : this;
    init2(inst, def);
    const deferred = inst._zod.deferred;
    if (deferred) {
      for (const fn of deferred) {
        fn();
      }
      inst._zod.deferred = void 0;
    }
    const pp = globalThis.__zod_globalConfig?.postProcessor;
    if (pp)
      pp(inst);
    return inst;
  }
  Object.defineProperty(_, "init", { value: init2 });
  Object.defineProperty(_, Symbol.hasInstance, {
    value: (inst) => {
      if (params?.Parent && inst instanceof params.Parent)
        return true;
      return inst?._zod?.traits?.has(name);
    }
  });
  Object.defineProperty(_, "name", { value: name });
  return _;
}
var $ZodAsyncError = class extends Error {
  constructor() {
    super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
  }
};
var $ZodEncodeError = class extends Error {
  constructor(name) {
    super(`Encountered unidirectional transform during encode: ${name}`);
    this.name = "ZodEncodeError";
  }
};
(_a = globalThis).__zod_globalConfig ?? (_a.__zod_globalConfig = {});
var globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
  if (newConfig)
    Object.assign(globalConfig, newConfig);
  return globalConfig;
}

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/errors.js
function _getMessage() {
  const internals = this._zod;
  internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
  return internals.message;
}
function _setMessage(value) {
  this._zod.message = value;
}
var _messageDesc = {
  get: _getMessage,
  set: _setMessage,
  enumerable: true,
  configurable: true
};
var _issuesDesc = { value: void 0, enumerable: false };
var _installedToString = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
var initializer = (inst, def) => {
  inst.name = "$ZodError";
  _issuesDesc.value = def;
  Object.defineProperty(inst, "issues", _issuesDesc);
  _issuesDesc.value = void 0;
  Object.defineProperty(inst, "message", _messageDesc);
  const proto = Object.getPrototypeOf(inst);
  if (!_installedToString.has(proto)) {
    _installedToString.add(proto);
    Object.defineProperty(proto, "toString", {
      configurable: true,
      enumerable: false,
      get() {
        const value = () => this.message;
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
        return value;
      },
      set(value) {
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
      }
    });
  }
};
var $ZodError = $constructor("$ZodError", initializer);
var $ZodRealError = $constructor("$ZodError", initializer, void 0, {
  Parent: Error
});
function node(obj, key, make) {
  if (!Object.prototype.hasOwnProperty.call(obj, key)) {
    if (key === "__proto__") {
      Object.defineProperty(obj, key, { value: make(), writable: true, enumerable: true, configurable: true });
    } else {
      obj[key] = make();
    }
  }
  return obj[key];
}
function flattenError(error2, mapper = (issue2) => issue2.message) {
  const fieldErrors = {};
  const formErrors = [];
  for (const sub of error2.issues) {
    if (sub.path.length > 0) {
      node(fieldErrors, sub.path[0], () => []).push(mapper(sub));
    } else {
      formErrors.push(mapper(sub));
    }
  }
  return { formErrors, fieldErrors };
}
function formatError(error2, mapper = (issue2) => issue2.message) {
  const fieldErrors = { _errors: [] };
  const processError = (error3, path = []) => {
    for (const issue2 of error3.issues) {
      if (issue2.code === "invalid_union" && issue2.errors.length) {
        issue2.errors.map((issues) => processError({ issues }, [...path, ...issue2.path]));
      } else if (issue2.code === "invalid_key") {
        processError({ issues: issue2.issues }, [...path, ...issue2.path]);
      } else if (issue2.code === "invalid_element") {
        processError({ issues: issue2.issues }, [...path, ...issue2.path]);
      } else {
        const fullpath = [...path, ...issue2.path];
        if (fullpath.length === 0) {
          fieldErrors._errors.push(mapper(issue2));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < fullpath.length) {
            const el = fullpath[i];
            const terminal = i === fullpath.length - 1;
            if (el === "_errors") {
              if (terminal)
                curr._errors.push(mapper(issue2));
              i++;
              continue;
            }
            if (!Object.prototype.hasOwnProperty.call(curr, el)) {
              Object.defineProperty(curr, el, {
                value: { _errors: [] },
                enumerable: true,
                writable: true,
                configurable: true
              });
            }
            const node2 = curr[el];
            if (terminal) {
              node2._errors.push(mapper(issue2));
            }
            curr = node2;
            i++;
          }
        }
      }
    }
  };
  processError(error2);
  return fieldErrors;
}

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/parse.js
function finalizeParams(callee, params) {
  return { callee: params?.callee ?? callee, Err: params?.Err };
}
var _parse = (_Err) => {
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
    const result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise) {
      throw new $ZodAsyncError();
    }
    if (result.issues.length) {
      const e = new (_params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, _params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _parseAsync = (_Err) => {
  const fn = async (schema, value, _ctx, params) => {
    const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
    let result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise)
      result = await result;
    if (result.issues.length) {
      const e = new (params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError();
  }
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
function failure(Err, issues, ctx) {
  let error2;
  return {
    success: false,
    get error() {
      if (!error2) {
        error2 = new Err(issues.map((iss) => finalizeIssue(iss, ctx, config())));
        issues = void 0;
        ctx = void 0;
      }
      return error2;
    },
    set error(e) {
      error2 = e;
      issues = void 0;
      ctx = void 0;
    }
  };
}
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
var COMPILE_INVALID = /* @__PURE__ */ Symbol.for("zod.compile.invalid");
var COMPILE_FALLBACK = /* @__PURE__ */ Symbol.for("zod.compile.fallback");
var validate = ((schema, value, _ctx) => {
  const validator = schema._zod.bag.validator;
  if (validator !== void 0) {
    if (validator(value) !== COMPILE_INVALID)
      return true;
    if (validator.definite === true && _ctx === void 0)
      return false;
  }
  return validateFallback(schema, value, _ctx);
});
function validateFallback(schema, value, _ctx) {
  const ctx = _ctx ? { ..._ctx, async: false, abortEarly: true } : { async: false, abortEarly: true };
  const fallbackRun = schema._zod.bag.fallbackRun;
  let result;
  if (fallbackRun) {
    ctx[COMPILE_FALLBACK] = true;
    result = fallbackRun({ value, issues: [] }, ctx);
  } else {
    result = schema._zod.run({ value, issues: [] }, ctx);
  }
  if (result instanceof Promise) {
    throw new $ZodAsyncError();
  }
  return result.issues.length === 0;
}
var validateAsync = async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true, abortEarly: true } : { async: true, abortEarly: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length === 0;
};
var _encode = (_Err) => {
  const parse2 = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return parse2(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decode = (_Err) => {
  const parse2 = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    return parse2(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _encodeAsync = (_Err) => {
  const parseAsync2 = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return await parseAsync2(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decodeAsync = (_Err) => {
  const parseAsync2 = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    return await parseAsync2(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _safeEncode = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParse(_Err)(schema, value, ctx);
};
var _safeDecode = (_Err) => (schema, value, _ctx) => {
  return _safeParse(_Err)(schema, value, _ctx);
};
var _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParseAsync(_Err)(schema, value, ctx);
};
var _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
  return _safeParseAsync(_Err)(schema, value, _ctx);
};

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/regexes.js
var cuid = /^[cC][0-9a-z]{6,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
function nanoidOfLength(length) {
  return new RegExp(`^[a-zA-Z0-9_-]{${length}}$`);
}
var duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
var uuid = (version2) => {
  if (!version2)
    return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
  return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version2}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
var email = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji = `^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
function emoji() {
  return new RegExp(_emoji, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;
var httpProtocol = /^https?$/;
var e164 = /^\+[1-9]\d{6,14}$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
function anchor(source) {
  return new RegExp(`^${source}$`);
}
var date = /* @__PURE__ */ anchor(dateSource);
function timeSource(args) {
  const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
  const regex = typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : args.seconds ? `${hhmm}:[0-5]\\d(?:\\.\\d+)?` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  return regex;
}
function time(args) {
  return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
  const opts = ["Z"];
  if (args.offset)
    opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
  const qualified = `${timeSource({ precision: args.precision, seconds: true })}(?:${opts.join("|")})`;
  const timeRegex = args.local ? `${qualified}|${timeSource({ precision: args.precision })}` : qualified;
  return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
var anyString = /^[\s\S]{0,}$/;
var number = /^-?\d+(?:\.\d+)?$/;
var boolean = /^(?:true|false)$/i;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/checks.js
var $ZodCheck = /* @__PURE__ */ $constructor("$ZodCheck", (inst, def) => {
  var _a3;
  inst._zod ?? (inst._zod = {});
  inst._zod.def = def;
  (_a3 = inst._zod).onattach ?? (_a3.onattach = []);
});
var _whenHasLength = (payload) => {
  const val = payload.value;
  return !nullish(val) && val.length !== void 0;
};
var numericOriginMap = {
  number: "number",
  bigint: "bigint",
  object: "date"
};
var $ZodCheckLessThan = /* @__PURE__ */ $constructor("$ZodCheckLessThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value <= def.value : payload.value < def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_big",
      maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckGreaterThan = /* @__PURE__ */ $constructor("$ZodCheckGreaterThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value >= def.value : payload.value > def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_small",
      minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMultipleOf = /* @__PURE__ */ $constructor("$ZodCheckMultipleOf", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    if (typeof payload.value !== typeof def.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    const isMultiple = typeof payload.value === "bigint" ? (
      // `value % 0n` throws, and nothing is a multiple of zero — the number branch already fails this way via NaN
      def.value !== BigInt(0) && payload.value % def.value === BigInt(0)
    ) : floatSafeRemainder(payload.value, def.value) === 0;
    if (isMultiple)
      return;
    payload.issues.push({
      origin: typeof payload.value,
      code: "not_multiple_of",
      divisor: def.value,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckNumberFormat = /* @__PURE__ */ $constructor("$ZodCheckNumberFormat", (inst, def) => {
  $ZodCheck.init(inst, def);
  def.format = def.format || "float64";
  const isInt = def.format?.includes("int");
  const origin = isInt ? "int" : "number";
  const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
  inst._zod.check = (payload) => {
    const input = payload.value;
    if (isInt) {
      if (!Number.isInteger(input)) {
        payload.issues.push({
          expected: origin,
          format: def.format,
          code: "invalid_type",
          continue: false,
          input,
          inst
        });
        return;
      }
      if (!Number.isSafeInteger(input)) {
        if (input > 0) {
          payload.issues.push({
            input,
            code: "too_big",
            maximum: Number.MAX_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        } else {
          payload.issues.push({
            input,
            code: "too_small",
            minimum: Number.MIN_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        }
        return;
      }
    }
    if (input < minimum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_small",
        minimum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
    if (input > maximum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_big",
        maximum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCheckMaxLength = /* @__PURE__ */ $constructor("$ZodCheckMaxLength", (inst, def) => {
  var _a3;
  $ZodCheck.init(inst, def);
  (_a3 = inst._zod.def).when ?? (_a3.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units > def.maximum ? codePointLength(input) : units;
    if (length <= def.maximum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_big",
      maximum: def.maximum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMinLength = /* @__PURE__ */ $constructor("$ZodCheckMinLength", (inst, def) => {
  var _a3;
  $ZodCheck.init(inst, def);
  (_a3 = inst._zod.def).when ?? (_a3.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.minimum && units < def.minimum * 2 ? codePointLength(input) : units;
    if (length >= def.minimum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_small",
      minimum: def.minimum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLengthEquals = /* @__PURE__ */ $constructor("$ZodCheckLengthEquals", (inst, def) => {
  var _a3;
  $ZodCheck.init(inst, def);
  (_a3 = inst._zod.def).when ?? (_a3.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.length && units <= def.length * 2 ? codePointLength(input) : units;
    if (length === def.length)
      return;
    const origin = getLengthableOrigin(input);
    const tooBig = length > def.length;
    payload.issues.push({
      origin,
      ...tooBig ? { code: "too_big", maximum: def.length } : { code: "too_small", minimum: def.length },
      inclusive: true,
      exact: true,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStringFormat = /* @__PURE__ */ $constructor("$ZodCheckStringFormat", (inst, def) => {
  var _a3, _b;
  $ZodCheck.init(inst, def);
  if (def.pattern)
    (_a3 = inst._zod).check ?? (_a3.check = (payload) => {
      def.pattern.lastIndex = 0;
      if (def.pattern.test(payload.value))
        return;
      payload.issues.push({
        origin: "string",
        code: "invalid_format",
        format: def.format,
        input: payload.value,
        ...def.pattern ? { pattern: def.pattern.toString() } : {},
        inst,
        continue: !def.abort
      });
    });
  else
    (_b = inst._zod).check ?? (_b.check = () => {
    });
});
var $ZodCheckRegex = /* @__PURE__ */ $constructor("$ZodCheckRegex", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    def.pattern.lastIndex = 0;
    if (def.pattern.test(payload.value))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      input: payload.value,
      pattern: def.pattern.toString(),
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLowerCase = /* @__PURE__ */ $constructor("$ZodCheckLowerCase", (inst, def) => {
  def.pattern ?? (def.pattern = lowercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckUpperCase = /* @__PURE__ */ $constructor("$ZodCheckUpperCase", (inst, def) => {
  def.pattern ?? (def.pattern = uppercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckIncludes = /* @__PURE__ */ $constructor("$ZodCheckIncludes", (inst, def) => {
  $ZodCheck.init(inst, def);
  const escapedRegex = escapeRegex(def.includes);
  const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position},}${escapedRegex}` : escapedRegex);
  def.pattern = pattern;
  inst._zod.check = (payload) => {
    if (payload.value.includes(def.includes, def.position))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "includes",
      includes: def.includes,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStartsWith = /* @__PURE__ */ $constructor("$ZodCheckStartsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.startsWith(def.prefix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "starts_with",
      prefix: def.prefix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckEndsWith = /* @__PURE__ */ $constructor("$ZodCheckEndsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.endsWith(def.suffix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "ends_with",
      suffix: def.suffix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckOverwrite = /* @__PURE__ */ $constructor("$ZodCheckOverwrite", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    payload.value = def.tx(payload.value);
  };
});

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/doc.js
var Doc = class {
  constructor(args = [], closed = {}) {
    this.content = [];
    this.indent = 0;
    this.args = args;
    this.closed = closed;
  }
  // the compiler catches a child's throw and keeps writing into this doc, so the indent has to unwind with it
  indented(fn) {
    this.indent += 1;
    try {
      fn(this);
    } finally {
      this.indent -= 1;
    }
  }
  write(arg) {
    if (typeof arg === "function") {
      arg(this, { execution: "sync" });
      arg(this, { execution: "async" });
      return;
    }
    const content = arg;
    const lines = content.split("\n").filter((x) => x);
    const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
    const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
    for (const line of dedented) {
      this.content.push(line);
    }
  }
  compile() {
    const F = Function;
    const content = this?.content ?? [``];
    const factory = new F(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {
${content.join("\n")}
};`);
    return factory(...Object.values(this.closed));
  }
};

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/versions.js
var version = {
  major: 4,
  minor: 6,
  patch: 7
};

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/schemas.js
var $ZodType = /* @__PURE__ */ $constructor("$ZodType", (inst, def) => {
  var _a3;
  inst ?? (inst = {});
  inst._zod.def = def;
  inst._zod.bag = inst._zod.bag || {};
  inst._zod.version = version;
  const defChecks = inst._zod.def.checks;
  const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
  for (const ch of checks) {
    for (const fn of ch._zod.onattach) {
      fn(inst);
    }
  }
  if (checks.length === 0) {
    (_a3 = inst._zod).deferred ?? (_a3.deferred = []);
    inst._zod.deferred?.push(() => {
      inst._zod.run = inst._zod.parse;
    });
  } else {
    const runChecks = (payload, checks2, ctx) => {
      if (payload.memo)
        return payload;
      let isAborted = aborted(payload);
      let asyncResult;
      for (const ch of checks2) {
        if (ch._zod.def.when) {
          if (explicitlyAborted(payload))
            continue;
          const shouldRun = ch._zod.def.when(payload);
          if (!shouldRun)
            continue;
        } else if (isAborted) {
          continue;
        }
        const currLen = payload.issues.length;
        const _ = ch._zod.check(payload);
        if (_ instanceof Promise && ctx?.async === false) {
          throw new $ZodAsyncError();
        }
        if (asyncResult || _ instanceof Promise) {
          asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
            await _;
            const nextLen = payload.issues.length;
            if (nextLen === currLen)
              return;
            attachSchema(payload.issues, currLen, inst);
            if (!isAborted)
              isAborted = aborted(payload, currLen);
          });
        } else {
          const nextLen = payload.issues.length;
          if (nextLen === currLen)
            continue;
          attachSchema(payload.issues, currLen, inst);
          if (!isAborted)
            isAborted = aborted(payload, currLen);
        }
      }
      if (asyncResult) {
        return asyncResult.then(() => {
          return payload;
        });
      }
      return payload;
    };
    const handleCanaryResult = (canary, payload, ctx) => {
      if (aborted(canary)) {
        canary.aborted = true;
        return canary;
      }
      const checkResult = runChecks(payload, checks, ctx);
      if (checkResult instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError();
        return checkResult.then((checkResult2) => inst._zod.parse(checkResult2, ctx));
      }
      return inst._zod.parse(checkResult, ctx);
    };
    inst._zod.run = (payload, ctx) => {
      if (ctx.skipChecks) {
        return inst._zod.parse(payload, ctx);
      }
      if (ctx.direction === "backward") {
        const canary = inst._zod.parse({ value: payload.value, issues: [] }, { ...ctx, skipChecks: true });
        if (canary instanceof Promise) {
          return canary.then((canary2) => {
            return handleCanaryResult(canary2, payload, ctx);
          });
        }
        return handleCanaryResult(canary, payload, ctx);
      }
      const result = inst._zod.parse(payload, ctx);
      if (result instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError();
        return result.then((result2) => runChecks(result2, checks, ctx));
      }
      return runChecks(result, checks, ctx);
    };
  }
}, {
  // Wrappers extend this by installing a richer factory over it; reading it eagerly would defeat the laziness.
  get "~standard"() {
    return hide(this, "~standard", standardProps(this));
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  }
});
var toStandardResult = (r, ctx) => r.issues.length ? { issues: r.issues.map((iss) => finalizeIssue(iss, ctx, config())) } : { value: r.value };
async function validateAsync2(inst, value) {
  const ctx = { async: true };
  return toStandardResult(await inst._zod.run({ value, issues: [] }, ctx), ctx);
}
function standardProps(inst) {
  return {
    validate: (value) => {
      const ctx = { async: false };
      try {
        const r = inst._zod.run({ value, issues: [] }, ctx);
        if (!(r instanceof Promise))
          return toStandardResult(r, ctx);
      } catch (_) {
      }
      return validateAsync2(inst, value);
    },
    vendor: "zod",
    version: 1
  };
}
var $ZodString = /* @__PURE__ */ $constructor("$ZodString", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = def.pattern ?? anyString;
  inst._zod.parse = (payload, _) => {
    if (def.coerce)
      try {
        payload.value = String(payload.value);
      } catch (_2) {
      }
    if (typeof payload.value === "string")
      return payload;
    payload.issues.push({
      expected: "string",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
var $ZodStringFormat = /* @__PURE__ */ $constructor("$ZodStringFormat", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  $ZodString.init(inst, def);
});
var $ZodGUID = /* @__PURE__ */ $constructor("$ZodGUID", (inst, def) => {
  def.pattern ?? (def.pattern = guid);
  $ZodStringFormat.init(inst, def);
});
var $ZodUUID = /* @__PURE__ */ $constructor("$ZodUUID", (inst, def) => {
  if (def.version) {
    const versionMap = {
      v1: 1,
      v2: 2,
      v3: 3,
      v4: 4,
      v5: 5,
      v6: 6,
      v7: 7,
      v8: 8
    };
    const v = versionMap[def.version];
    if (v === void 0)
      throw new Error(`Invalid UUID version: "${def.version}"`);
    def.pattern ?? (def.pattern = uuid(v));
  } else
    def.pattern ?? (def.pattern = uuid());
  $ZodStringFormat.init(inst, def);
});
var $ZodEmail = /* @__PURE__ */ $constructor("$ZodEmail", (inst, def) => {
  def.pattern ?? (def.pattern = email);
  $ZodStringFormat.init(inst, def);
});
var URL_BAD_FORMAT = 1;
var URL_UNPARSEABLE = 2;
function canParseURL(input) {
  try {
    if (typeof URL !== "undefined" && typeof URL.canParse === "function")
      return URL.canParse(input);
    new URL(input);
    return true;
  } catch {
    return false;
  }
}
function validateURL(trimmed, def) {
  if (!("normalize" in def) && !("hostname" in def) && !("protocol" in def)) {
    return canParseURL(trimmed) || URL_UNPARSEABLE;
  }
  return parseURLObject(trimmed, def);
}
function parseURLObject(trimmed, def) {
  if (!def.normalize && def.protocol?.source === httpProtocol.source && !/^https?:\/\//i.test(trimmed)) {
    return URL_BAD_FORMAT;
  }
  try {
    if (typeof URL !== "undefined") {
      const URLStatic = URL;
      if (typeof URLStatic.parse === "function")
        return URLStatic.parse(trimmed) ?? URL_UNPARSEABLE;
    }
    return new URL(trimmed);
  } catch {
    return URL_UNPARSEABLE;
  }
}
var asciiTabOrNewline = /[\t\n\r]/g;
function stripTabAndNewline(value) {
  return value.replace(asciiTabOrNewline, "");
}
function urlHostnameOk(url, hostname) {
  hostname.lastIndex = 0;
  return hostname.test(url.hostname);
}
function urlProtocolOk(url, protocol) {
  protocol.lastIndex = 0;
  return protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
}
var $ZodURL = /* @__PURE__ */ $constructor("$ZodURL", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    try {
      const trimmed = payload.value.trim();
      const url = validateURL(trimmed, def);
      if (url === URL_BAD_FORMAT) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid URL format",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === URL_UNPARSEABLE) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === true) {
        payload.value = stripTabAndNewline(trimmed);
        return;
      }
      if (def.hostname && !urlHostnameOk(url, def.hostname)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid hostname",
          pattern: def.hostname.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      if (def.protocol && !urlProtocolOk(url, def.protocol)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid protocol",
          pattern: def.protocol.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      payload.value = def.normalize ? url.href : stripTabAndNewline(trimmed);
      return;
    } catch (_) {
      payload.issues.push({
        code: "invalid_format",
        format: "url",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodEmoji = /* @__PURE__ */ $constructor("$ZodEmoji", (inst, def) => {
  def.pattern ?? (def.pattern = emoji());
  $ZodStringFormat.init(inst, def);
});
var $ZodNanoID = /* @__PURE__ */ $constructor("$ZodNanoID", (inst, def) => {
  if (def.length !== void 0 && (!Number.isInteger(def.length) || def.length < 1))
    throw new Error(`Invalid nanoid length: ${def.length}`);
  def.pattern ?? (def.pattern = def.length === void 0 ? nanoid : nanoidOfLength(def.length));
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID = /* @__PURE__ */ $constructor("$ZodCUID", (inst, def) => {
  def.pattern ?? (def.pattern = cuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID2 = /* @__PURE__ */ $constructor("$ZodCUID2", (inst, def) => {
  def.pattern ?? (def.pattern = cuid2);
  $ZodStringFormat.init(inst, def);
});
var $ZodULID = /* @__PURE__ */ $constructor("$ZodULID", (inst, def) => {
  def.pattern ?? (def.pattern = ulid);
  $ZodStringFormat.init(inst, def);
});
var $ZodXID = /* @__PURE__ */ $constructor("$ZodXID", (inst, def) => {
  def.pattern ?? (def.pattern = xid);
  $ZodStringFormat.init(inst, def);
});
var $ZodKSUID = /* @__PURE__ */ $constructor("$ZodKSUID", (inst, def) => {
  def.pattern ?? (def.pattern = ksuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodISODateTime = /* @__PURE__ */ $constructor("$ZodISODateTime", (inst, def) => {
  def.pattern ?? (def.pattern = datetime(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODate = /* @__PURE__ */ $constructor("$ZodISODate", (inst, def) => {
  def.pattern ?? (def.pattern = date);
  $ZodStringFormat.init(inst, def);
});
var $ZodISOTime = /* @__PURE__ */ $constructor("$ZodISOTime", (inst, def) => {
  def.pattern ?? (def.pattern = time(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODuration = /* @__PURE__ */ $constructor("$ZodISODuration", (inst, def) => {
  def.pattern ?? (def.pattern = duration);
  $ZodStringFormat.init(inst, def);
});
var $ZodIPv4 = /* @__PURE__ */ $constructor("$ZodIPv4", (inst, def) => {
  def.pattern ?? (def.pattern = ipv4);
  $ZodStringFormat.init(inst, def);
});
var ipv6Alphabet = /^[0-9a-fA-F:.]+$/;
function isValidIPv6(value) {
  if (!ipv6Alphabet.test(value))
    return false;
  return canParseURL(`http://[${value}]`);
}
var $ZodIPv6 = /* @__PURE__ */ $constructor("$ZodIPv6", (inst, def) => {
  def.pattern ?? (def.pattern = ipv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidIPv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "ipv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCIDRv4 = /* @__PURE__ */ $constructor("$ZodCIDRv4", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv4);
  $ZodStringFormat.init(inst, def);
});
function isValidCIDRv6(value) {
  const parts = value.split("/");
  if (parts.length !== 2)
    return false;
  const [address, prefix] = parts;
  if (!prefix)
    return false;
  const prefixNum = Number(prefix);
  if (`${prefixNum}` !== prefix)
    return false;
  if (prefixNum < 0 || prefixNum > 128)
    return false;
  return isValidIPv6(address);
}
var $ZodCIDRv6 = /* @__PURE__ */ $constructor("$ZodCIDRv6", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidCIDRv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "cidrv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
function isValidBase64(data) {
  if (data === "")
    return true;
  if (/\s/.test(data))
    return false;
  if (data.length % 4 !== 0)
    return false;
  try {
    atob(data);
    return true;
  } catch {
    return false;
  }
}
var base64Charset = /^[0-9a-zA-Z+/]*={0,2}$/;
var $ZodBase64 = /* @__PURE__ */ $constructor("$ZodBase64", (inst, def) => {
  def.pattern ?? (def.pattern = base64Charset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var base64urlCharset = /^[A-Za-z0-9_-]*$/;
function isValidBase64URL(data) {
  if (!base64urlCharset.test(data))
    return false;
  const base642 = data.replace(/[-_]/g, (c2) => c2 === "-" ? "+" : "/");
  const padded = base642.padEnd(Math.ceil(base642.length / 4) * 4, "=");
  return isValidBase64(padded);
}
var $ZodBase64URL = /* @__PURE__ */ $constructor("$ZodBase64URL", (inst, def) => {
  def.pattern ?? (def.pattern = base64urlCharset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64URL(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64url",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodE164 = /* @__PURE__ */ $constructor("$ZodE164", (inst, def) => {
  def.pattern ?? (def.pattern = e164);
  $ZodStringFormat.init(inst, def);
});
function isValidJWT(token, algorithm = null) {
  try {
    const tokensParts = token.split(".");
    if (tokensParts.length !== 3)
      return false;
    const [header] = tokensParts;
    if (!header)
      return false;
    const parsedHeader = JSON.parse(atob(header));
    if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT")
      return false;
    if (!parsedHeader.alg)
      return false;
    if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm))
      return false;
    return true;
  } catch {
    return false;
  }
}
var $ZodJWT = /* @__PURE__ */ $constructor("$ZodJWT", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidJWT(payload.value, def.alg))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "jwt",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodNumber = /* @__PURE__ */ $constructor("$ZodNumber", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = number;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Number(payload.value);
      } catch (_) {
      }
    const input = payload.value;
    if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) {
      return payload;
    }
    const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : void 0 : void 0;
    payload.issues.push({
      expected: "number",
      code: "invalid_type",
      input,
      inst,
      ...received ? { received } : {}
    });
    return payload;
  };
});
var $ZodNumberFormat = /* @__PURE__ */ $constructor("$ZodNumberFormat", (inst, def) => {
  $ZodCheckNumberFormat.init(inst, def);
  $ZodNumber.init(inst, def);
});
var $ZodBoolean = /* @__PURE__ */ $constructor("$ZodBoolean", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = boolean;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Boolean(payload.value);
      } catch (_) {
      }
    const input = payload.value;
    if (typeof input === "boolean")
      return payload;
    payload.issues.push({
      expected: "boolean",
      code: "invalid_type",
      input,
      inst
    });
    return payload;
  };
});
var $ZodUnknown = /* @__PURE__ */ $constructor("$ZodUnknown", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload) => payload;
});
var $ZodNever = /* @__PURE__ */ $constructor("$ZodNever", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    payload.issues.push({
      expected: "never",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
function capSize(inst, size2) {
  const caps = sizeCaps(inst._zod.def.checks);
  if (!caps.length)
    return;
  const cap = Math.min(...caps.map((c2) => c2[0]));
  const parse2 = inst._zod.parse;
  inst._zod.parse = (payload, ctx) => {
    const n = size2(payload.value);
    if (n > cap && !ctx?.skipChecks && ctx?.direction !== "backward") {
      for (const [max, ch] of sizeCaps(inst._zod.def.checks)) {
        if (n > max && ch._zod.def.when(payload)) {
          const start = payload.issues.length;
          ch._zod.check(payload);
          payload.issues[start].continue = false;
          attachSchema(payload.issues, start, inst);
          return payload;
        }
      }
    }
    return parse2(payload, ctx);
  };
}
var arraySize = (input) => Array.isArray(input) ? input.length : -1;
function handleArrayResult(result, final, index) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(index, result.issues));
  }
  final.value[index] = result.value;
}
var $ZodArray = /* @__PURE__ */ $constructor("$ZodArray", (inst, def) => {
  $ZodType.init(inst, def);
  const memo2 = globalConfig.memoizer;
  memo2?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!Array.isArray(input)) {
      payload.issues.push({
        expected: "array",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo2 ? memo2.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
    const proms = [];
    const abortEarly = ctx?.abortEarly;
    for (let i = 0; i < input.length; i++) {
      const item = input[i];
      const result = def.element._zod.run({
        value: item,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        proms.push(result.then((result2) => handleArrayResult(result2, payload, i)));
      } else {
        handleArrayResult(result, payload, i);
        if (abortEarly && result.issues.length !== 0 && aborted(result))
          break;
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
  capSize(inst, arraySize);
});
function handlePropertyResult(result, final, key, input, optin, optout) {
  const isPresent = key in input;
  const isOptionalOut = optout === "optional";
  if (!isPresent && isOptionalOut && optin === "optional") {
    return;
  }
  if (result.issues.length) {
    if (optin !== void 0 && isOptionalOut && !isPresent) {
      return;
    }
    final.issues.push(...prefixIssues(key, result.issues));
  }
  if (!isPresent && optin === void 0) {
    if (!result.issues.length) {
      final.issues.push({
        code: "invalid_type",
        expected: "nonoptional",
        input: void 0,
        path: [key]
      });
    }
    return;
  }
  if (result.value === void 0) {
    if (isPresent || optin === "defaulted" && !isOptionalOut) {
      final.value[key] = void 0;
    }
  } else {
    final.value[key] = result.value;
  }
}
var NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
  const keys = Object.keys(def.shape);
  const ownSymbols = Object.getOwnPropertySymbols(def.shape);
  const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
  const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
  for (const k of allKeys) {
    if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) {
      throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
    }
  }
  const okeys = optionalKeys(def.shape);
  return {
    ...def,
    allKeys,
    symbolKeys,
    // string-only: handleCatchall matches it against `for...in`, which never yields a symbol
    keySet: new Set(keys),
    numKeys: keys.length,
    optionalKeys: new Set(okeys)
  };
}
function handleCatchall(proms, input, payload, ctx, def, inst, abortEarly) {
  const unrecognized = [];
  const keySet = def.keySet;
  const _catchall = def.catchall._zod;
  const t = _catchall.def.type;
  const optin = _catchall.optin;
  const optout = _catchall.optout;
  let seen = 0;
  for (const key in input) {
    if (abortEarly && payload.issues.length !== seen) {
      if (aborted(payload, seen))
        break;
      seen = payload.issues.length;
    }
    if (keySet.has(key))
      continue;
    if (key === "__proto__") {
      if (t === "never")
        unrecognized.push(key);
      continue;
    }
    if (t === "never") {
      unrecognized.push(key);
      continue;
    }
    const r = _catchall.run({ value: input[key], issues: [] }, ctx);
    if (r instanceof Promise) {
      proms.push(r.then((r2) => handlePropertyResult(r2, payload, key, input, optin, optout)));
    } else {
      handlePropertyResult(r, payload, key, input, optin, optout);
    }
  }
  if (unrecognized.length) {
    payload.issues.push({
      code: "unrecognized_keys",
      keys: unrecognized,
      input,
      inst,
      // Describes the shape of the input, not the validity of the parsed value, so it never aborts. The parse still fails; the schema's own checks just get to run first, and an enclosing intersection can reconcile the key against a sibling operand.
      continue: true
    });
  }
  if (!proms.length)
    return payload;
  return Promise.all(proms).then(() => {
    return payload;
  });
}
var $ZodObject = /* @__PURE__ */ $constructor("$ZodObject", (inst, def) => {
  $ZodType.init(inst, def);
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  const sh = desc?.get ? desc.get.raw : def.shape ?? {};
  if (sh) {
    const get = () => {
      const newSh = { ...sh };
      Object.defineProperty(def, "shape", { value: newSh });
      get.raw = newSh;
      return newSh;
    };
    get.raw = sh;
    Object.defineProperty(def, "shape", { get });
  }
  const _normalized = cached(() => normalizeDef(def));
  defineLazyInternal(inst, "propValues", (zod) => {
    const shape = zod.def.shape;
    const propValues = {};
    for (const key in shape) {
      const field = shape[key]._zod;
      if (field.values) {
        if (!Object.prototype.hasOwnProperty.call(propValues, key)) {
          assignProp(propValues, key, /* @__PURE__ */ new Set());
        }
        for (const v of field.values)
          propValues[key].add(v);
        if (field.optin !== void 0)
          propValues[key].add(void 0);
      }
    }
    return propValues;
  });
  const isObject2 = isObject;
  const catchall = def.catchall;
  let value;
  const memo2 = globalConfig.memoizer;
  memo2?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo2 ? memo2.alloc(inst, payload, {}, ctx) : {};
    const proms = [];
    const shape = value.shape;
    const abortEarly = ctx?.abortEarly;
    let seen = payload.issues.length;
    for (const key of value.allKeys) {
      if (abortEarly && payload.issues.length !== seen) {
        if (aborted(payload, seen))
          break;
        seen = payload.issues.length;
      }
      if (key === "__proto__")
        continue;
      const el = shape[key];
      const optin = el._zod.optin;
      const optout = el._zod.optout;
      const r = el._zod.run({ value: input[key], issues: [] }, ctx);
      if (r instanceof Promise) {
        proms.push(r.then((r2) => handlePropertyResult(r2, payload, key, input, optin, optout)));
      } else {
        handlePropertyResult(r, payload, key, input, optin, optout);
      }
    }
    if (!catchall) {
      return proms.length ? Promise.all(proms).then(() => payload) : payload;
    }
    return handleCatchall(proms, input, payload, ctx, _normalized.value, inst, abortEarly === true);
  };
});
var $ZodObjectJIT = /* @__PURE__ */ $constructor("$ZodObjectJIT", (inst, def) => {
  $ZodObject.init(inst, def);
  const superParse = inst._zod.parse;
  const _normalized = cached(() => normalizeDef(def));
  const memo2 = globalConfig.memoizer;
  const generateFastpass = (shape) => {
    const normalized = _normalized.value;
    const syms = normalized.symbolKeys;
    const doc = new Doc(["payload", "ctx"], { shape, inst, memo: memo2, syms });
    const parseStr = (k) => `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
    const prefixStr = (id, k) => `
          let ${id}_ab = false;
          for (let i = 0; i < ${id}.issues.length; i++) {
            const iss = ${id}.issues[i];
            iss.path = iss.path ? [${k}, ...iss.path] : [${k}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${id}_ab = true;
          }
          if (${id}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
    doc.write(`const input = payload.value;`);
    const ids = /* @__PURE__ */ Object.create(null);
    let counter = 0;
    for (const key of normalized.allKeys) {
      ids[key] = `key_${counter++}`;
    }
    doc.write(memo2 ? `const newResult = memo.alloc(inst, payload, {}, ctx);` : `const newResult = {};`);
    for (const key of normalized.allKeys) {
      if (key === "__proto__")
        continue;
      const id = ids[key];
      const k = typeof key === "symbol" ? `syms[${syms.indexOf(key)}]` : esc(key);
      const isPresent = `${k} in input`;
      const schema = shape[key];
      const optin = schema?._zod?.optin;
      const isOptionalIn = optin !== void 0;
      const isOptionalOut = schema?._zod?.optout === "optional";
      doc.write(`const ${id} = ${parseStr(k)};`);
      if (isOptionalIn && isOptionalOut) {
        const assign = optin === "optional" ? `${id}_present` : `${id}.value !== undefined || ${id}_present`;
        doc.write(`
        const ${id}_present = ${isPresent};
        if (!${id}.issues.length || ${id}_present) {
          if (${id}.issues.length) {${prefixStr(id, k)}
          }

          if (${assign}) {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
      } else if (!isOptionalIn) {
        doc.write(`
        const ${id}_present = ${isPresent};
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${id}_present) {
          newResult[${k}] = ${id}.value;
        }

      `);
      } else {
        doc.write(`
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
      `);
        if (optin === "defaulted") {
          doc.write(`newResult[${k}] = ${id}.value;`);
        } else {
          doc.write(`
        if (${id}.value !== undefined || ${isPresent}) {
          newResult[${k}] = ${id}.value;
        }
      `);
        }
      }
    }
    doc.write(`payload.value = newResult;`);
    doc.write(`return payload;`);
    return doc.compile();
  };
  let fastpass;
  const isObject2 = isObject;
  const jit = !globalConfig.jitless;
  const allowsEval2 = allowsEval;
  const fastEnabled = jit && allowsEval2.value;
  const catchall = def.catchall;
  let value;
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
      if (!fastpass)
        fastpass = generateFastpass(def.shape);
      payload = fastpass(payload, ctx);
      if (!catchall)
        return payload;
      return handleCatchall([], input, payload, ctx, value, inst, ctx?.abortEarly === true);
    }
    return superParse(payload, ctx);
  };
});
function handleUnionResults(results, final, inst, ctx) {
  for (const result of results) {
    if (result.issues.length === 0) {
      final.value = result.value;
      return final;
    }
  }
  const nonaborted = results.filter((r) => !aborted(r));
  if (nonaborted.length === 1) {
    final.value = nonaborted[0].value;
    return nonaborted[0];
  }
  final.issues.push({
    code: "invalid_union",
    input: final.value,
    inst,
    errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  });
  return final;
}
var $ZodUnion = /* @__PURE__ */ $constructor("$ZodUnion", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== void 0) ? "optional" : void 0);
  defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : void 0);
  defineLazyInternal(inst, "values", (zod) => {
    if (zod.def.options.every((o) => o._zod.values)) {
      return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
    }
    return void 0;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    if (zod.def.options.every((o) => o._zod.pattern)) {
      const patterns = zod.def.options.map((o) => o._zod.pattern);
      return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
    }
    return void 0;
  });
  const first = def.options.length === 1 ? def.options[0]._zod.run : null;
  inst._zod.parse = (payload, ctx) => {
    if (first) {
      return first(payload, ctx);
    }
    let async = false;
    const results = [];
    for (const option of def.options) {
      const result = option._zod.run({
        value: payload.value,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        results.push(result);
        async = true;
      } else {
        if (result.issues.length === 0)
          return result;
        results.push(result);
      }
    }
    if (!async)
      return handleUnionResults(results, payload, inst, ctx);
    return Promise.all(results).then((results2) => {
      return handleUnionResults(results2, payload, inst, ctx);
    });
  };
});
var $ZodIntersection = /* @__PURE__ */ $constructor("$ZodIntersection", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    const left = def.left._zod.run({ value: input, issues: [] }, ctx);
    const right = def.right._zod.run({ value: input, issues: [] }, ctx);
    const async = left instanceof Promise || right instanceof Promise;
    if (async) {
      return Promise.all([left, right]).then(([left2, right2]) => {
        return handleIntersectionResults(payload, left2, right2);
      });
    }
    return handleIntersectionResults(payload, left, right);
  };
});
function mergeValues(a, b) {
  if (a === b) {
    return { valid: true, data: a };
  }
  if (a instanceof Date && b instanceof Date && +a === +b) {
    return { valid: true, data: a };
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const bKeys = Object.keys(b);
    const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    if (Object.prototype.hasOwnProperty.call(newObj, "__proto__"))
      delete newObj.__proto__;
    for (const key of sharedKeys) {
      if (key === "__proto__")
        continue;
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
        };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return { valid: false, mergeErrorPath: [] };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
        };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  }
  return { valid: false, mergeErrorPath: [] };
}
function handleIntersectionResults(result, left, right) {
  const unrecKeys = /* @__PURE__ */ new Map();
  let unrecIssue;
  const keyIssues = /* @__PURE__ */ new Map();
  const collect = (iss, side) => {
    let keys;
    if (iss.code === "unrecognized_keys" && !iss.path?.length) {
      unrecIssue ?? (unrecIssue = iss);
      keys = iss.keys;
    } else if (iss.code === "invalid_key" && iss.origin === "record" && iss.path?.length === 1) {
      const k = String(iss.path[0]);
      if (!keyIssues.has(k))
        keyIssues.set(k, iss);
      keys = [k];
    } else {
      return false;
    }
    for (const k of keys) {
      if (!unrecKeys.has(k))
        unrecKeys.set(k, {});
      unrecKeys.get(k)[side] = true;
    }
    return true;
  };
  for (const iss of left.issues) {
    if (!collect(iss, "l"))
      result.issues.push(iss);
  }
  for (const iss of right.issues) {
    if (!collect(iss, "r"))
      result.issues.push(iss);
  }
  const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
  if (bothKeys.length) {
    const aggregated = unrecIssue ? bothKeys.filter((k) => unrecIssue.keys.includes(k)) : [];
    if (aggregated.length)
      result.issues.push({ ...unrecIssue, keys: aggregated });
    for (const k of bothKeys) {
      if (!aggregated.includes(k) && keyIssues.has(k))
        result.issues.push(keyIssues.get(k));
    }
  }
  const merged = mergeValues(left.value, right.value);
  if (!merged.valid) {
    if (aborted(result))
      return result;
    throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.mergeErrorPath)}`);
  }
  result.value = merged.data;
  return result;
}
var $ZodEnum = /* @__PURE__ */ $constructor("$ZodEnum", (inst, def) => {
  $ZodType.init(inst, def);
  const values = getEnumValues(def.entries);
  const valuesSet = new Set(values);
  inst._zod.values = valuesSet;
  defineLazyInternal(inst, "pattern", (zod) => {
    const patternValues = getEnumValues(zod.def.entries).filter((k) => propertyKeyTypes.has(typeof k));
    return new RegExp(patternValues.length ? `^(${patternValues.map((o) => escapeRegex(o.toString())).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (valuesSet.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodLiteral = /* @__PURE__ */ $constructor("$ZodLiteral", (inst, def) => {
  $ZodType.init(inst, def);
  const values = new Set(def.values);
  inst._zod.values = values;
  defineLazyInternal(inst, "pattern", (zod) => {
    const vals = zod.def.values;
    return new RegExp(vals.length ? `^(${vals.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (values.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values: def.values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodTransform = /* @__PURE__ */ $constructor("$ZodTransform", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  globalConfig.memoizer?.guard(inst);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    const _out = def.transform(payload.value, payload);
    if (ctx.async) {
      const output = _out instanceof Promise ? _out : Promise.resolve(_out);
      return output.then((output2) => {
        payload.value = output2;
        return payload;
      });
    }
    if (_out instanceof Promise) {
      throw new $ZodAsyncError();
    }
    payload.value = _out;
    return payload;
  };
});
function handleOptionalResult(payload, result) {
  payload.value = result.issues.length ? void 0 : result.value;
  return payload;
}
var $ZodOptional = /* @__PURE__ */ $constructor("$ZodOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  inst._zod.optout = "optional";
  defineLazyInternal(inst, "values", (zod) => {
    const values = zod.def.innerType._zod.values;
    return values ? /* @__PURE__ */ new Set([...values, void 0]) : void 0;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === void 0) {
      if (def.innerType._zod.optin !== "defaulted")
        return payload;
      const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
      if (result instanceof Promise)
        return result.then((result2) => handleOptionalResult(payload, result2));
      return handleOptionalResult(payload, result);
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodExactOptional = /* @__PURE__ */ $constructor("$ZodExactOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "pattern", (zod) => zod.def.innerType._zod.pattern);
  inst._zod.parse = (payload, ctx) => {
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNullable = /* @__PURE__ */ $constructor("$ZodNullable", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : void 0;
  });
  defineLazyInternal(inst, "values", (zod) => {
    return zod.def.innerType._zod.values ? /* @__PURE__ */ new Set([...zod.def.innerType._zod.values, null]) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === null)
      return payload;
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodDefault = /* @__PURE__ */ $constructor("$ZodDefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === void 0) {
      payload.value = def.defaultValue;
      return payload;
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => handleDefaultResult(result2, def));
    }
    return handleDefaultResult(result, def);
  };
});
function handleDefaultResult(payload, def) {
  if (payload.value === void 0) {
    payload.value = def.defaultValue;
  }
  return payload;
}
var $ZodPrefault = /* @__PURE__ */ $constructor("$ZodPrefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === void 0) {
      payload.value = def.defaultValue;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNonOptional = /* @__PURE__ */ $constructor("$ZodNonOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => {
    const v = zod.def.innerType._zod.values;
    return v ? new Set([...v].filter((x) => x !== void 0)) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => handleNonOptionalResult(result2, inst));
    }
    return handleNonOptionalResult(result, inst);
  };
});
function handleNonOptionalResult(payload, inst) {
  if (!payload.issues.length && payload.value === void 0) {
    payload.issues.push({
      code: "invalid_type",
      expected: "nonoptional",
      input: payload.value,
      inst
    });
  }
  return payload;
}
function handleCatchResult(payload, result, def, ctx) {
  if (!result.issues.length) {
    payload.value = result.value;
    if (result.memo)
      payload.memo = true;
    return payload;
  }
  payload.value = def.catchValue({
    ...result,
    value: payload.value,
    error: {
      issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
    },
    input: payload.value
  });
  return payload;
}
var $ZodCatch = /* @__PURE__ */ $constructor("$ZodCatch", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => handleCatchResult(payload, result2, def, ctx));
    }
    return handleCatchResult(payload, result, def, ctx);
  };
});
var $ZodPipe = /* @__PURE__ */ $constructor("$ZodPipe", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.in._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.in._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.out._zod.optout);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.in._zod.propValues);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      const right = def.out._zod.run(payload, ctx);
      if (right instanceof Promise) {
        return right.then((right2) => handlePipeResult(right2, def.in, ctx));
      }
      return handlePipeResult(right, def.in, ctx);
    }
    const left = def.in._zod.run(payload, ctx);
    if (left instanceof Promise) {
      return left.then((left2) => handlePipeResult(left2, def.out, ctx));
    }
    return handlePipeResult(left, def.out, ctx);
  };
});
function handlePipeResult(left, next, ctx) {
  if (left.issues.some((iss) => iss.code !== "unrecognized_keys")) {
    left.aborted = true;
    return left;
  }
  return next._zod.run({ value: left.value, issues: left.issues }, ctx);
}
var $ZodReadonly = /* @__PURE__ */ $constructor("$ZodReadonly", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.innerType._zod.propValues);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType?._zod?.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType?._zod?.optout);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then(handleReadonlyResult);
    }
    return handleReadonlyResult(result);
  };
});
function handleReadonlyResult(payload) {
  if (!payload.memo)
    payload.value = Object.freeze(payload.value);
  return payload;
}
var $ZodCustom = /* @__PURE__ */ $constructor("$ZodCustom", (inst, def) => {
  $ZodCheck.init(inst, def);
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _) => {
    return payload;
  };
  inst._zod.check = (payload) => {
    const input = payload.value;
    const r = def.fn(input);
    if (r instanceof Promise) {
      return r.then((r2) => handleRefineResult(r2, payload, input, inst));
    }
    handleRefineResult(r, payload, input, inst);
    return;
  };
});
function handleRefineResult(result, payload, input, inst) {
  if (!result) {
    const _iss = {
      code: "custom",
      input,
      inst,
      // incorporates params.error into issue reporting
      path: [...inst._zod.def.path ?? []],
      // incorporates params.error into issue reporting
      continue: !inst._zod.def.abort
      // params: inst._zod.def.params,
    };
    if (inst._zod.def.params)
      _iss.params = inst._zod.def.params;
    payload.issues.push(issue(_iss));
  }
}

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/memoizer.js
var $ZodCyclicError = class extends Error {
  constructor() {
    super(`Cannot parse a reference cycle that closes through a transform`);
    this.name = "ZodCyclicError";
  }
};
var STATE = "~memo";
var NO_ISSUES = [];
function isRef(value) {
  return value !== null && typeof value === "object";
}
function cloneIssues(issues) {
  return issues.map((iss) => iss.path ? { ...iss, path: iss.path.slice() } : { ...iss });
}
var recursive = /* @__PURE__ */ new WeakMap();
var NONE = 0;
var ASSUMED = 1;
var PROVEN = 2;
function isRecursive(inst, stack, resolve) {
  const cached2 = recursive.get(inst);
  if (cached2 !== void 0)
    return cached2 ? PROVEN : NONE;
  if (stack.has(inst))
    return PROVEN;
  stack.add(inst);
  let result = NONE;
  const check = (child) => {
    if (result !== PROVEN && child?._zod) {
      const answer = isRecursive(child, stack, resolve);
      if (answer > result)
        result = answer;
    }
  };
  const shape = (sh, spread) => {
    let answer = NONE;
    for (const key of Reflect.ownKeys(sh)) {
      const desc = Object.getOwnPropertyDescriptor(sh, key);
      if (spread && !desc.enumerable)
        continue;
      const child = desc.get ? ASSUMED : desc.value?._zod ? isRecursive(desc.value, stack, resolve) : NONE;
      if (child > answer)
        answer = child;
    }
    return answer;
  };
  const merge2 = (answer) => {
    if (answer > result)
      result = answer;
  };
  const def = inst._zod.def;
  const kind = def.type;
  switch (kind) {
    case "object": {
      const raw = rawShape(def);
      merge2(raw ? shape(raw, true) : ASSUMED);
      check(def.catchall);
      break;
    }
    case "array":
      check(def.element);
      break;
    case "tuple":
      for (const el of def.items)
        check(el);
      check(def.rest);
      break;
    case "record":
    case "map":
      check(def.keyType);
      check(def.valueType);
      break;
    case "set":
      check(def.valueType);
      break;
    case "union":
      for (const el of def.options)
        check(el);
      break;
    case "intersection":
      check(def.left);
      check(def.right);
      break;
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
    case "promise":
    case "success":
      check(def.innerType);
      break;
    case "pipe":
      check(def.in);
      check(def.out);
      break;
    case "function":
      check(def.input);
      check(def.output);
      break;
    // `$ZodLazy` caches its inner on the def, so a resolved edge is followed exactly
    case "lazy": {
      const inner = def._cachedInner ?? (resolve ? inst._zod.innerType : void 0);
      merge2(inner ? isRecursive(inner, stack, false) : ASSUMED);
      break;
    }
    // a leaf by choice: `parts` are regex fragments, not data positions
    case "template_literal":
    // leaves
    case "string":
    case "number":
    case "int":
    case "boolean":
    case "bigint":
    case "symbol":
    case "undefined":
    case "null":
    case "void":
    case "never":
    case "any":
    case "unknown":
    case "date":
    case "nan":
    case "enum":
    case "literal":
    case "file":
    case "transform":
    case "custom":
      break;
    default: {
      kind;
      for (const key in def) {
        const desc = Object.getOwnPropertyDescriptor(def, key);
        if (!desc || desc.get)
          continue;
        const value = desc.value;
        if (!value || typeof value !== "object")
          continue;
        if (value._zod)
          check(value);
        else if (Array.isArray(value))
          for (const el of value)
            check(el);
      }
    }
  }
  stack.delete(inst);
  return settle(inst, result);
}
function settle(inst, answer) {
  if (answer !== ASSUMED)
    recursive.set(inst, answer === PROVEN);
  return answer;
}
function bucketFor(state, inst) {
  let bucket = state.buckets.get(inst);
  if (!bucket) {
    bucket = /* @__PURE__ */ new WeakMap();
    state.buckets.set(inst, bucket);
  }
  return bucket;
}
var handoff;
var open = [];
var memo = {
  alloc(_inst, payload, empty) {
    const bucket = handoff;
    if (!bucket)
      return empty;
    handoff = void 0;
    const entry = { value: empty, issues: null };
    bucket.set(payload.value, entry);
    open.push(entry);
    return empty;
  },
  guard(inst) {
    var _a3;
    (_a3 = inst._zod).deferred ?? (_a3.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (ctx.direction !== "backward" && isBackEdge(ctx, payload.value))
          throw new $ZodCyclicError();
        return base(payload, ctx);
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  },
  attach(inst) {
    var _a3;
    let isRecursiveInst;
    let rechecked = false;
    let lastCtx;
    let lastBucket;
    (_a3 = inst._zod).deferred ?? (_a3.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (isRecursiveInst === void 0) {
          const walked = isRecursive(inst, /* @__PURE__ */ new Set(), false);
          if (walked === NONE) {
            inst._zod.parse = base;
            if (inst._zod.run === wrapped)
              inst._zod.run = base;
            return base(payload, ctx);
          }
          if (walked === PROVEN || rechecked)
            isRecursiveInst = true;
          else
            rechecked = true;
        }
        const input = payload.value;
        if (!isRef(input))
          return base(payload, ctx);
        let state = ctx[STATE];
        if (!state) {
          state = { buckets: /* @__PURE__ */ new WeakMap(), backEdges: void 0 };
          ctx[STATE] = state;
        }
        let bucket;
        if (lastCtx === ctx) {
          bucket = lastBucket;
        } else {
          bucket = bucketFor(state, inst);
          lastCtx = ctx;
          lastBucket = bucket;
        }
        const hit = bucket.get(input);
        if (hit) {
          payload.value = hit.value;
          if (hit.issues) {
            if (hit.issues.length)
              payload.issues.push(...cloneIssues(hit.issues));
          } else {
            payload.memo = true;
            state.backEdges ?? (state.backEdges = /* @__PURE__ */ new WeakSet());
            state.backEdges.add(hit.value);
          }
          return payload;
        }
        handoff = bucket;
        const depth = open.length;
        const result = base(payload, ctx);
        handoff = void 0;
        const entry = open.length > depth ? open.pop() : void 0;
        if (result instanceof Promise) {
          return result.then((r) => {
            if (entry)
              entry.issues = r.issues.length ? cloneIssues(r.issues) : NO_ISSUES;
            return r;
          });
        }
        if (entry)
          entry.issues = result.issues.length ? cloneIssues(result.issues) : NO_ISSUES;
        return result;
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  }
};
function memoizer() {
  return memo;
}
function isBackEdge(ctx, value) {
  const backEdges = ctx[STATE]?.backEdges;
  return backEdges !== void 0 && isRef(value) && backEdges.has(value);
}

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/locales/en.js
var error = () => {
  const Sizable = {
    string: { unit: "characters", verb: "to have" },
    file: { unit: "bytes", verb: "to have" },
    array: { unit: "items", verb: "to have" },
    set: { unit: "items", verb: "to have" },
    map: { unit: "entries", verb: "to have" }
  };
  function getSizing(origin) {
    return Sizable[origin] ?? null;
  }
  const FormatDictionary = {
    regex: "input",
    email: "email address",
    url: "URL",
    emoji: "emoji",
    uuid: "UUID",
    uuidv4: "UUIDv4",
    uuidv6: "UUIDv6",
    nanoid: "nanoid",
    guid: "GUID",
    cuid: "cuid",
    cuid2: "cuid2",
    ulid: "ULID",
    xid: "XID",
    ksuid: "KSUID",
    datetime: "ISO datetime",
    date: "ISO date",
    time: "ISO time",
    duration: "ISO duration",
    ipv4: "IPv4 address",
    ipv6: "IPv6 address",
    mac: "MAC address",
    cidrv4: "IPv4 range",
    cidrv6: "IPv6 range",
    base64: "base64-encoded string",
    base64url: "base64url-encoded string",
    json_string: "JSON string",
    e164: "E.164 number",
    currency_code: "currency code",
    credit_card: "credit card number",
    iban: "IBAN",
    jwt: "JWT",
    template_literal: "input"
  };
  const TypeDictionary = {
    // Compatibility: "nan" -> "NaN" for display
    nan: "NaN"
    // All other type names omitted - they fall back to raw values via ?? operator
  };
  function getTypeName(type, input) {
    if (type === "number" && typeof input === "number" && !Number.isFinite(input)) {
      return String(input);
    }
    return TypeDictionary[type] ?? type;
  }
  return (issue2) => {
    switch (issue2.code) {
      case "invalid_type": {
        const expected = getTypeName(issue2.expected);
        const receivedType = parsedType(issue2.input);
        const received = getTypeName(receivedType, issue2.input);
        return `Invalid input: expected ${expected}, received ${received}`;
      }
      case "invalid_value":
        if (issue2.values.length === 1)
          return `Invalid input: expected ${stringifyPrimitive(issue2.values[0])}`;
        return `Invalid option: expected one of ${joinValues(issue2.values, "|")}`;
      case "too_big": {
        const adj = issue2.exact ? "exactly " : issue2.inclusive ? "<=" : "<";
        const sizing = getSizing(issue2.origin);
        if (sizing)
          return `Too big: expected ${issue2.origin ?? "value"} to have ${adj}${issue2.maximum.toString()} ${sizing.unit ?? "elements"}`;
        return `Too big: expected ${issue2.origin ?? "value"} to be ${adj}${issue2.maximum.toString()}`;
      }
      case "too_small": {
        const adj = issue2.exact ? "exactly " : issue2.inclusive ? ">=" : ">";
        const sizing = getSizing(issue2.origin);
        if (sizing) {
          return `Too small: expected ${issue2.origin} to have ${adj}${issue2.minimum.toString()} ${sizing.unit}`;
        }
        return `Too small: expected ${issue2.origin} to be ${adj}${issue2.minimum.toString()}`;
      }
      case "invalid_format": {
        const _issue = issue2;
        if (_issue.format === "starts_with") {
          return `Invalid string: must start with "${_issue.prefix}"`;
        }
        if (_issue.format === "ends_with")
          return `Invalid string: must end with "${_issue.suffix}"`;
        if (_issue.format === "includes")
          return `Invalid string: must include "${_issue.includes}"`;
        if (_issue.format === "regex")
          return `Invalid string: must match pattern ${_issue.pattern}`;
        return `Invalid ${FormatDictionary[_issue.format] ?? issue2.format}`;
      }
      case "not_multiple_of":
        return `Invalid number: must be a multiple of ${issue2.divisor}`;
      case "unrecognized_keys":
        return `Unrecognized key${issue2.keys.length > 1 ? "s" : ""}: ${joinValues(issue2.keys, ", ")}`;
      case "invalid_key":
        return `Invalid key in ${issue2.origin}`;
      case "invalid_union":
        if (issue2.options && Array.isArray(issue2.options) && issue2.options.length > 0) {
          const opts = issue2.options.map((o) => `'${o}'`).join(" | ");
          return `Invalid discriminator value. Expected ${opts}`;
        }
        if (issue2.inclusive === false) {
          return "Invalid input: more than one option matched";
        }
        return "Invalid input";
      case "invalid_element":
        return `Invalid value in ${issue2.origin}`;
      default:
        return `Invalid input`;
    }
  };
};
function en_default() {
  return {
    localeError: error()
  };
}

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/registries.js
var _a2;
var $ZodRegistry = class {
  constructor() {
    this._map = /* @__PURE__ */ new WeakMap();
    this._idmap = /* @__PURE__ */ new Map();
  }
  add(schema, ..._meta) {
    const meta2 = _meta[0];
    this._map.set(schema, meta2);
    if (meta2 && typeof meta2 === "object" && "id" in meta2) {
      this._idmap.set(meta2.id, schema);
    }
    return this;
  }
  clear() {
    this._map = /* @__PURE__ */ new WeakMap();
    this._idmap = /* @__PURE__ */ new Map();
    return this;
  }
  remove(schema) {
    const meta2 = this._map.get(schema);
    if (meta2 && typeof meta2 === "object" && "id" in meta2) {
      this._idmap.delete(meta2.id);
    }
    this._map.delete(schema);
    return this;
  }
  get(schema) {
    const p = schema._zod.parent;
    if (p) {
      const pm = { ...this.get(p) ?? {} };
      delete pm.id;
      const f = { ...pm, ...this._map.get(schema) };
      return Object.keys(f).length ? f : void 0;
    }
    return this._map.get(schema);
  }
  has(schema) {
    return this._map.has(schema);
  }
};
function registry() {
  return new $ZodRegistry();
}
(_a2 = globalThis).__zod_globalRegistry ?? (_a2.__zod_globalRegistry = registry());
var globalRegistry = globalThis.__zod_globalRegistry;

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/api.js
function snapshotChecks(def) {
  if (def.checks)
    def.checks = [...def.checks];
  return def;
}
// @__NO_SIDE_EFFECTS__
function _string(Class2, params) {
  return new Class2(snapshotChecks({ type: "string", ...normalizeParams(params) }));
}
// @__NO_SIDE_EFFECTS__
function _email(Class2, params) {
  return new Class2({
    type: "string",
    format: "email",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _guid(Class2, params) {
  return new Class2({
    type: "string",
    format: "guid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v4",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v6",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv7(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v7",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _url(Class2, params) {
  return new Class2({
    type: "string",
    format: "url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _emoji2(Class2, params) {
  return new Class2({
    type: "string",
    format: "emoji",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _nanoid(Class2, params) {
  return new Class2({
    type: "string",
    format: "nanoid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "cuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cuid2(Class2, params) {
  return new Class2({
    type: "string",
    format: "cuid2",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ulid(Class2, params) {
  return new Class2({
    type: "string",
    format: "ulid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _xid(Class2, params) {
  return new Class2({
    type: "string",
    format: "xid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ksuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "ksuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ipv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "ipv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ipv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "ipv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cidrv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "cidrv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cidrv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "cidrv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _base64(Class2, params) {
  return new Class2({
    type: "string",
    format: "base64",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _base64url(Class2, params) {
  return new Class2({
    type: "string",
    format: "base64url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _e164(Class2, params) {
  return new Class2({
    type: "string",
    format: "e164",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _jwt(Class2, params) {
  return new Class2({
    type: "string",
    format: "jwt",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDateTime(Class2, params) {
  return new Class2({
    type: "string",
    format: "datetime",
    check: "string_format",
    offset: false,
    local: false,
    precision: null,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDate(Class2, params) {
  return new Class2({
    type: "string",
    format: "date",
    check: "string_format",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoTime(Class2, params) {
  return new Class2({
    type: "string",
    format: "time",
    check: "string_format",
    precision: null,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDuration(Class2, params) {
  return new Class2({
    type: "string",
    format: "duration",
    check: "string_format",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _number(Class2, params) {
  return new Class2(snapshotChecks({ type: "number", checks: [], ...normalizeParams(params) }));
}
// @__NO_SIDE_EFFECTS__
function _int(Class2, params) {
  return new Class2({
    type: "number",
    check: "number_format",
    abort: false,
    format: "safeint",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _boolean(Class2, params) {
  return new Class2({
    type: "boolean",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _unknown(Class2) {
  return new Class2({
    type: "unknown"
  });
}
// @__NO_SIDE_EFFECTS__
function _never(Class2, params) {
  return new Class2({
    type: "never",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _lt(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
// @__NO_SIDE_EFFECTS__
function _lte(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
// @__NO_SIDE_EFFECTS__
function _gt(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
// @__NO_SIDE_EFFECTS__
function _gte(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
// @__NO_SIDE_EFFECTS__
function _multipleOf(value, params) {
  return new $ZodCheckMultipleOf({
    check: "multiple_of",
    ...normalizeParams(params),
    value
  });
}
// @__NO_SIDE_EFFECTS__
function _maxLength(maximum, params) {
  const ch = new $ZodCheckMaxLength({
    check: "max_length",
    ...normalizeParams(params),
    maximum
  });
  return ch;
}
// @__NO_SIDE_EFFECTS__
function _minLength(minimum, params) {
  return new $ZodCheckMinLength({
    check: "min_length",
    ...normalizeParams(params),
    minimum
  });
}
// @__NO_SIDE_EFFECTS__
function _length(length, params) {
  return new $ZodCheckLengthEquals({
    check: "length_equals",
    ...normalizeParams(params),
    length
  });
}
// @__NO_SIDE_EFFECTS__
function _regex(pattern, params) {
  return new $ZodCheckRegex({
    check: "string_format",
    format: "regex",
    ...normalizeParams(params),
    pattern
  });
}
// @__NO_SIDE_EFFECTS__
function _lowercase(params) {
  return new $ZodCheckLowerCase({
    check: "string_format",
    format: "lowercase",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uppercase(params) {
  return new $ZodCheckUpperCase({
    check: "string_format",
    format: "uppercase",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _includes(includes, params) {
  return new $ZodCheckIncludes({
    check: "string_format",
    format: "includes",
    ...normalizeParams(params),
    includes
  });
}
// @__NO_SIDE_EFFECTS__
function _startsWith(prefix, params) {
  return new $ZodCheckStartsWith({
    check: "string_format",
    format: "starts_with",
    ...normalizeParams(params),
    prefix
  });
}
// @__NO_SIDE_EFFECTS__
function _endsWith(suffix, params) {
  return new $ZodCheckEndsWith({
    check: "string_format",
    format: "ends_with",
    ...normalizeParams(params),
    suffix
  });
}
// @__NO_SIDE_EFFECTS__
function _overwrite(tx) {
  return new $ZodCheckOverwrite({
    check: "overwrite",
    tx
  });
}
// @__NO_SIDE_EFFECTS__
function _normalize(form) {
  return /* @__PURE__ */ _overwrite((input) => input.normalize(form));
}
// @__NO_SIDE_EFFECTS__
function _trim() {
  return /* @__PURE__ */ _overwrite((input) => input.trim());
}
// @__NO_SIDE_EFFECTS__
function _toLowerCase() {
  return /* @__PURE__ */ _overwrite((input) => input.toLowerCase());
}
// @__NO_SIDE_EFFECTS__
function _toUpperCase() {
  return /* @__PURE__ */ _overwrite((input) => input.toUpperCase());
}
// @__NO_SIDE_EFFECTS__
function _slugify() {
  return /* @__PURE__ */ _overwrite((input) => slugify(input));
}
// @__NO_SIDE_EFFECTS__
function _array(Class2, element, params) {
  return new Class2({
    type: "array",
    element,
    // get element() {
    //   return element;
    // },
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _refine(Class2, fn, _params) {
  const schema = new Class2({
    type: "custom",
    check: "custom",
    fn,
    ...normalizeParams(_params)
  });
  return schema;
}
// @__NO_SIDE_EFFECTS__
function _superRefine(fn, params) {
  const ch = /* @__PURE__ */ _check((payload) => {
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, ch._zod.def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = ch);
        _issue.continue ?? (_issue.continue = !ch._zod.def.abort);
        payload.issues.push(issue(_issue));
      }
    };
    return fn(payload.value, payload);
  }, params);
  return ch;
}
// @__NO_SIDE_EFFECTS__
function _check(fn, params) {
  const ch = new $ZodCheck({
    check: "custom",
    ...normalizeParams(params)
  });
  ch._zod.check = fn;
  return ch;
}

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/to-json-schema.js
function assignProps(target, ...sources) {
  for (const source of sources) {
    for (const key of Reflect.ownKeys(source)) {
      if (Object.prototype.propertyIsEnumerable.call(source, key)) {
        assignProp(target, key, source[key]);
      }
    }
  }
  return target;
}
function initializeContext(params) {
  let target = params?.target ?? "draft-2020-12";
  if (target === "draft-4")
    target = "draft-04";
  if (target === "draft-7")
    target = "draft-07";
  return {
    processors: params.processors ?? {},
    metadataRegistry: params?.metadata ?? globalRegistry,
    target,
    unrepresentable: params?.unrepresentable ?? "throw",
    override: params?.override ?? (() => {
    }),
    io: params?.io ?? "output",
    counter: 0,
    seen: /* @__PURE__ */ new Map(),
    sharedDefsExtractedFor: void 0,
    sharedEmitDoneFor: void 0,
    cycles: params?.cycles ?? "ref",
    reused: params?.reused ?? "inline",
    intersections: [],
    deferred: [],
    external: params?.external ?? void 0
  };
}
function handleUnrepresentable(schema, ctx, json, params, message) {
  const result = typeof ctx.unrepresentable === "function" ? ctx.unrepresentable({ zodSchema: schema, path: params.path, message }) : ctx.unrepresentable;
  if (result === "any")
    return false;
  if (result === void 0 || result === "throw")
    throw new Error(message);
  Object.assign(json, result);
  return true;
}
function processSchema(schema, ctx, _params = { path: [], schemaPath: [] }) {
  var _a3;
  const def = schema._zod.def;
  const seen = ctx.seen.get(schema);
  if (seen) {
    seen.count++;
    const isCycle = _params.schemaPath.includes(schema);
    if (isCycle) {
      seen.cycle = _params.path;
    }
    return seen.schema;
  }
  const result = { schema: {}, count: 1, cycle: void 0, path: _params.path };
  ctx.seen.set(schema, result);
  ctx.sharedDefsExtractedFor = void 0;
  ctx.sharedEmitDoneFor = void 0;
  const overrideSchema = schema._zod.toJSONSchema?.();
  if (overrideSchema) {
    result.schema = overrideSchema;
  } else {
    const params = {
      ..._params,
      schemaPath: [..._params.schemaPath, schema],
      path: _params.path
    };
    if (schema._zod.processJSONSchema) {
      schema._zod.processJSONSchema(ctx, result.schema, params);
    } else {
      const _json = result.schema;
      const processor = ctx.processors[def.type];
      if (!processor) {
        throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
      }
      processor(schema, ctx, _json, params);
    }
    const parent = schema._zod.parent;
    if (parent) {
      if (!result.ref)
        result.ref = parent;
      processSchema(parent, ctx, params);
      ctx.seen.get(parent).isParent = true;
    }
  }
  const meta2 = ctx.metadataRegistry.get(schema);
  if (meta2)
    assignProps(result.schema, meta2);
  if (ctx.io === "input" && isTransforming(schema)) {
    delete result.schema.examples;
    delete result.schema.default;
  }
  if (ctx.io === "input" && "_prefault" in result.schema)
    (_a3 = result.schema).default ?? (_a3.default = result.schema._prefault);
  delete result.schema._prefault;
  const _result = ctx.seen.get(schema);
  return _result.schema;
}
function encodeJSONPointerSegment(segment) {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}
function extractDefs(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  if (ctx.external && ctx.sharedDefsExtractedFor === ctx.external)
    return;
  const idToSchema = /* @__PURE__ */ new Map();
  for (const entry of ctx.seen.entries()) {
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      const existing = idToSchema.get(id);
      if (existing && existing !== entry[0]) {
        throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
      }
      idToSchema.set(id, entry[0]);
    }
  }
  const makeURI = (entry) => {
    const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
    if (ctx.external) {
      const externalId = ctx.external.registry.get(entry[0])?.id;
      const uriGenerator = ctx.external.uri ?? ((id2) => id2);
      if (externalId) {
        return { ref: uriGenerator(externalId) };
      }
      const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
      entry[1].defId = id;
      return { defId: id, ref: `${uriGenerator("__shared")}#/${defsSegment}/${encodeJSONPointerSegment(id)}` };
    }
    const uriPrefix = `#`;
    const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
    if (entry[1] === root && !entry[1].schema.id) {
      return { ref: uriPrefix };
    }
    const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
    return { defId, ref: defUriPrefix + encodeJSONPointerSegment(defId) };
  };
  const extractToDef = (entry) => {
    if (entry[1].schema.$ref) {
      return;
    }
    const seen = entry[1];
    const { ref, defId } = makeURI(entry);
    seen.def = { ...seen.schema };
    if (defId)
      seen.defId = defId;
    const schema2 = seen.schema;
    for (const key in schema2) {
      delete schema2[key];
    }
    schema2.$ref = ref;
  };
  if (ctx.cycles === "throw") {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.cycle) {
        throw new Error(`Cycle detected: #/${seen.cycle?.join("/")}/<root>

Set the \`cycles\` parameter to \`"ref"\` to resolve cyclical schemas with defs.`);
      }
    }
  }
  for (const entry of ctx.seen.entries()) {
    const seen = entry[1];
    if (schema === entry[0]) {
      extractToDef(entry);
      continue;
    }
    if (ctx.external) {
      const ext = ctx.external.registry.get(entry[0])?.id;
      if (schema !== entry[0] && ext) {
        extractToDef(entry);
        continue;
      }
    }
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      extractToDef(entry);
      continue;
    }
    if (seen.cycle) {
      extractToDef(entry);
      continue;
    }
    if (seen.count > 1) {
      if (ctx.reused === "ref") {
        extractToDef(entry);
      }
    }
  }
  if (ctx.external)
    ctx.sharedDefsExtractedFor = ctx.external;
}
function compactTypeUnion(schema) {
  const options = schema.anyOf;
  if (!Array.isArray(options) || options.length === 0 || schema.type !== void 0)
    return;
  const types = [];
  for (const option of options) {
    if (!option || typeof option !== "object")
      return;
    compactTypeUnion(option);
    const keys = Object.keys(option);
    if (keys.length !== 1 || keys[0] !== "type")
      return;
    const type = option.type;
    for (const member of Array.isArray(type) ? type : [type]) {
      if (typeof member !== "string")
        return;
      if (!types.includes(member))
        types.push(member);
    }
  }
  delete schema.anyOf;
  schema.type = types.length === 1 ? types[0] : types;
}
var FOLDABLE_KEYS = /* @__PURE__ */ new Set(["type", "properties", "required", "additionalProperties"]);
var UNION_KEYS = ["oneOf", "anyOf"];
function undeclaredConstraint(member) {
  const extra = member.additionalProperties;
  if (extra === void 0 || extra === false || typeof extra !== "object" || extra === null)
    return null;
  return Object.keys(extra).length ? extra : null;
}
function foldObjects(members2) {
  const objects = [];
  for (const member of members2) {
    if (typeof member !== "object" || member.type !== "object")
      return null;
    for (const key in member) {
      if (!FOLDABLE_KEYS.has(key))
        return null;
    }
    objects.push(member);
  }
  const properties = {};
  const required2 = /* @__PURE__ */ new Set();
  for (const object2 of objects) {
    for (const key in object2.properties) {
      if (Object.prototype.hasOwnProperty.call(properties, key))
        continue;
      const parts = [];
      for (const other of objects) {
        const part2 = other.properties?.[key] ?? undeclaredConstraint(other);
        if (part2 === null || part2 === void 0)
          continue;
        if (!parts.some((seen) => JSON.stringify(seen) === JSON.stringify(part2)))
          parts.push(part2);
      }
      const merged = parts.length === 1 ? parts[0] : foldObjects(parts) ?? { allOf: parts };
      assignProp(properties, key, merged);
    }
    for (const key of object2.required ?? [])
      required2.add(key);
  }
  const folded = { type: "object", properties };
  if (required2.size)
    folded.required = [...required2];
  if (objects.every((object2) => object2.additionalProperties === false)) {
    folded.additionalProperties = false;
  } else {
    const constraints = [];
    for (const object2 of objects) {
      const constraint = undeclaredConstraint(object2);
      if (constraint && !constraints.some((seen) => JSON.stringify(seen) === JSON.stringify(constraint)))
        constraints.push(constraint);
    }
    if (constraints.length === 1)
      folded.additionalProperties = constraints[0];
    else if (constraints.length > 1)
      folded.additionalProperties = { allOf: constraints };
  }
  return folded;
}
function foldIntersection(json) {
  const allOf = json.allOf;
  if (!Array.isArray(allOf) || allOf.length < 2)
    return;
  for (const key of FOLDABLE_KEYS)
    if (key in json)
      return;
  const unions = allOf.filter((m) => UNION_KEYS.some((k) => Array.isArray(m[k])));
  let folded = null;
  if (!unions.length) {
    folded = foldObjects(allOf);
  } else {
    const union2 = unions[0];
    const keyword = UNION_KEYS.find((k) => Array.isArray(union2[k]));
    if (Object.keys(union2).length !== 1)
      return;
    const rest = allOf.filter((m) => m !== union2);
    const branches = union2[keyword].map((branch) => foldObjects([...rest, branch]));
    if (branches.some((b) => !b))
      return;
    folded = { [keyword]: branches };
  }
  if (!folded)
    return;
  delete json.allOf;
  assignProps(json, folded);
}
function finalize(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  const flattenRef = (zodSchema) => {
    const seen = ctx.seen.get(zodSchema);
    if (seen.ref === null)
      return;
    const schema2 = seen.def ?? seen.schema;
    const _cached = { ...schema2 };
    const ref = seen.ref;
    seen.ref = null;
    if (ref) {
      flattenRef(ref);
      const refSeen = ctx.seen.get(ref);
      const refSchema = refSeen.schema;
      if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
        schema2.allOf = schema2.allOf ?? [];
        schema2.allOf.push(refSchema);
      } else {
        assignProps(schema2, refSchema);
      }
      assignProps(schema2, _cached);
      const isParentRef = zodSchema._zod.parent === ref;
      if (isParentRef) {
        for (const key in schema2) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (!(key in _cached)) {
            delete schema2[key];
          }
        }
      }
      if (refSchema.$ref && refSeen.def) {
        for (const key in schema2) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (key in refSeen.def && JSON.stringify(schema2[key]) === JSON.stringify(refSeen.def[key])) {
            delete schema2[key];
          }
        }
      }
    }
    const parent = zodSchema._zod.parent;
    if (parent && parent !== ref) {
      flattenRef(parent);
      const parentSeen = ctx.seen.get(parent);
      if (parentSeen?.schema.$ref) {
        schema2.$ref = parentSeen.schema.$ref;
        if (parentSeen.def) {
          for (const key in schema2) {
            if (key === "$ref" || key === "allOf")
              continue;
            if (key in parentSeen.def && JSON.stringify(schema2[key]) === JSON.stringify(parentSeen.def[key])) {
              delete schema2[key];
            }
          }
        }
      }
    }
    ctx.override({
      zodSchema,
      jsonSchema: schema2,
      path: seen.path ?? []
    });
  };
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of [...ctx.seen.entries()].reverse()) {
      flattenRef(entry[0]);
    }
    if (ctx.target !== "openapi-3.0") {
      for (const entry of ctx.seen.entries()) {
        compactTypeUnion(entry[1].def ?? entry[1].schema);
      }
    }
    for (const rewrite of ctx.deferred)
      rewrite();
    if (ctx.intersections.length) {
      const carriers = /* @__PURE__ */ new Map();
      for (const seen of ctx.seen.values()) {
        for (const json of [seen.schema, seen.def]) {
          const allOf = json?.allOf;
          if (!Array.isArray(allOf))
            continue;
          const existing = carriers.get(allOf);
          if (existing)
            existing.push(json);
          else
            carriers.set(allOf, [json]);
        }
      }
      for (const allOf of ctx.intersections) {
        for (const json of carriers.get(allOf) ?? [])
          foldIntersection(json);
      }
    }
  }
  const result = {};
  if (ctx.target === "draft-2020-12") {
    result.$schema = "https://json-schema.org/draft/2020-12/schema";
  } else if (ctx.target === "draft-07") {
    result.$schema = "http://json-schema.org/draft-07/schema#";
  } else if (ctx.target === "draft-04") {
    result.$schema = "http://json-schema.org/draft-04/schema#";
  } else if (ctx.target === "openapi-3.0") {
  } else {
  }
  if (ctx.external?.uri) {
    const id = ctx.external.registry.get(schema)?.id;
    if (!id)
      throw new Error("Schema is missing an `id` property");
    result.$id = ctx.external.uri(id);
  }
  assignProps(result, root.defId ? root.schema : root.def ?? root.schema);
  const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
  if (rootMetaId !== void 0 && result.id === rootMetaId)
    delete result.id;
  const defs = ctx.external?.defs ?? {};
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.def && seen.defId) {
        if (seen.def.id === seen.defId)
          delete seen.def.id;
        assignProp(defs, seen.defId, seen.def);
      }
    }
  }
  if (ctx.external)
    ctx.sharedEmitDoneFor = ctx.external;
  if (ctx.external) {
  } else {
    if (Object.keys(defs).length > 0) {
      if (ctx.target === "draft-2020-12") {
        result.$defs = defs;
      } else {
        result.definitions = defs;
      }
    }
  }
  try {
    const finalized = JSON.parse(JSON.stringify(result));
    Object.defineProperty(finalized, "~standard", {
      value: {
        ...schema["~standard"],
        jsonSchema: {
          input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
          output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
        }
      },
      enumerable: false,
      writable: false
    });
    return finalized;
  } catch (_err) {
    throw new Error("Error converting schema to JSON.");
  }
}
function isTransforming(_schema, _ctx) {
  const ctx = _ctx ?? { seen: /* @__PURE__ */ new Set() };
  if (ctx.seen.has(_schema))
    return false;
  ctx.seen.add(_schema);
  const def = _schema._zod.def;
  if (def.type === "transform")
    return true;
  if (def.type === "array")
    return isTransforming(def.element, ctx);
  if (def.type === "set")
    return isTransforming(def.valueType, ctx);
  if (def.type === "lazy")
    return isTransforming(def.getter(), ctx);
  if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault" || def.type === "catch") {
    return isTransforming(def.innerType, ctx);
  }
  if (def.type === "intersection") {
    return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
  }
  if (def.type === "record" || def.type === "map") {
    return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
  }
  if (def.type === "pipe") {
    if (_schema._zod.traits.has("$ZodCodec"))
      return true;
    return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
  }
  if (def.type === "object") {
    for (const key in def.shape) {
      if (isTransforming(def.shape[key], ctx))
        return true;
    }
    return false;
  }
  if (def.type === "union") {
    for (const option of def.options) {
      if (isTransforming(option, ctx))
        return true;
    }
    return false;
  }
  if (def.type === "tuple") {
    for (const item of def.items) {
      if (isTransforming(item, ctx))
        return true;
    }
    if (def.rest && isTransforming(def.rest, ctx))
      return true;
    return false;
  }
  return false;
}
var createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
  const ctx = initializeContext({ ...params, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
var createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
  const { libraryOptions, target } = params ?? {};
  const ctx = initializeContext({ ...libraryOptions ?? {}, target, io, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/core/json-schema-processors.js
var narrowMin = (agg, key, value) => {
  if (agg[key] === void 0 || value > agg[key])
    agg[key] = value;
};
var narrowMax = (agg, key, value) => {
  if (agg[key] === void 0 || value < agg[key])
    agg[key] = value;
};
var narrowBoth = (agg, value) => {
  narrowMin(agg, "minimum", value);
  narrowMax(agg, "maximum", value);
};
var addDivisor = (agg, value) => {
  agg.multipleOf ?? (agg.multipleOf = []);
  if (!agg.multipleOf.includes(value))
    agg.multipleOf.push(value);
};
var addPattern = (agg, pattern) => {
  agg.patterns ?? (agg.patterns = /* @__PURE__ */ new Set());
  agg.patterns.add(pattern);
};
var intersectMime = (agg, mime) => {
  agg.mime = agg.mime ? agg.mime.filter((m) => mime.includes(m)) : [...mime];
};
var setFormat = (agg, format) => {
  agg.format = format;
  if (format.includes("int"))
    agg.isInt = true;
};
var minContributor = (agg, def) => narrowMin(agg, "minimum", def.minimum);
var maxContributor = (agg, def) => narrowMax(agg, "maximum", def.maximum);
var formatContributor = (ranges) => (agg, def) => {
  setFormat(agg, def.format);
  const [minimum, maximum] = ranges[def.format];
  narrowMin(agg, "minimum", minimum);
  narrowMax(agg, "maximum", maximum);
};
var contributors = {
  greater_than: (agg, def) => narrowMin(agg, def.inclusive ? "minimum" : "exclusiveMinimum", def.value),
  less_than: (agg, def) => narrowMax(agg, def.inclusive ? "maximum" : "exclusiveMaximum", def.value),
  multiple_of: (agg, def) => addDivisor(agg, def.value),
  number_format: formatContributor(NUMBER_FORMAT_RANGES),
  bigint_format: formatContributor(BIGINT_FORMAT_RANGES),
  min_length: minContributor,
  max_length: maxContributor,
  length_equals: (agg, def) => narrowBoth(agg, def.length),
  min_size: minContributor,
  max_size: maxContributor,
  size_equals: (agg, def) => narrowBoth(agg, def.size),
  string_format: (agg, def) => {
    setFormat(agg, def.format);
    if (def.pattern)
      addPattern(agg, def.pattern);
    if (def.format === "base64" || def.format === "base64url")
      agg.contentEncoding = def.format;
    if (def.local || def.precision === -1)
      agg.laxFormat = true;
  },
  mime_type: (agg, def) => intersectMime(agg, def.mime)
};
function aggregateChecks(schema) {
  const agg = {};
  const def = schema._zod.def;
  const list = schema._zod.traits.has("$ZodCheck") ? [schema, ...def.checks ?? []] : def.checks ?? [];
  for (const ch of list)
    contributors[ch._zod.def.check]?.(agg, ch._zod.def);
  const bag = schema._zod.bag;
  if (bag.minimum !== void 0)
    narrowMin(agg, "minimum", bag.minimum);
  if (bag.exclusiveMinimum !== void 0)
    narrowMin(agg, "exclusiveMinimum", bag.exclusiveMinimum);
  if (bag.maximum !== void 0)
    narrowMax(agg, "maximum", bag.maximum);
  if (bag.exclusiveMaximum !== void 0)
    narrowMax(agg, "exclusiveMaximum", bag.exclusiveMaximum);
  if (bag.multipleOf !== void 0)
    addDivisor(agg, bag.multipleOf);
  if (bag.format !== void 0) {
    agg.format ?? (agg.format = bag.format);
    if (bag.format.includes("int"))
      agg.isInt = true;
  }
  if (bag.mime)
    intersectMime(agg, bag.mime);
  for (const pattern of bag.patterns ?? [])
    addPattern(agg, pattern);
  return agg;
}
var formatMap = {
  guid: "uuid",
  url: "uri",
  datetime: "date-time",
  json_string: "json-string",
  regex: ""
  // do not set
};
var exactPatterns = /* @__PURE__ */ new Map([
  [base64Charset, base64],
  [base64urlCharset, base64url]
]);
var exactPattern = (p) => exactPatterns.get(p) ?? p;
var stringProcessor = (schema, ctx, _json, _params) => {
  const json = _json;
  json.type = "string";
  const { minimum, maximum, format, patterns, contentEncoding, laxFormat } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minLength = minimum;
  if (typeof maximum === "number")
    json.maxLength = maximum;
  if (format) {
    json.format = formatMap[format] ?? format;
    if (json.format === "")
      delete json.format;
    if (format === "time" || laxFormat) {
      delete json.format;
    }
  }
  if (contentEncoding)
    json.contentEncoding = contentEncoding;
  if (patterns && patterns.size > 0) {
    const patternList = [...patterns].map(exactPattern);
    if (patternList.length === 1)
      json.pattern = patternList[0].source;
    else if (patternList.length > 1) {
      json.allOf = [
        ...patternList.map((regex) => ({
          ...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
          pattern: regex.source
        }))
      ];
    }
  }
};
var numberProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const { minimum, maximum, multipleOf, exclusiveMaximum, exclusiveMinimum, isInt } = aggregateChecks(schema);
  json.type = isInt ? "integer" : "number";
  const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
  const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
  const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
  if (exMin) {
    if (legacy) {
      json.minimum = exclusiveMinimum;
      json.exclusiveMinimum = true;
    } else {
      json.exclusiveMinimum = exclusiveMinimum;
    }
  } else if (typeof minimum === "number") {
    json.minimum = minimum;
  }
  if (exMax) {
    if (legacy) {
      json.maximum = exclusiveMaximum;
      json.exclusiveMaximum = true;
    } else {
      json.exclusiveMaximum = exclusiveMaximum;
    }
  } else if (typeof maximum === "number") {
    json.maximum = maximum;
  }
  if (multipleOf) {
    const divisors = /* @__PURE__ */ new Set();
    for (const divisor of multipleOf) {
      if (Number.isFinite(divisor) && divisor !== 0)
        divisors.add(Math.abs(divisor));
      else
        handleUnrepresentable(schema, ctx, json, params, `A multipleOf divisor of ${divisor} cannot be represented in JSON Schema`);
    }
    const [first, ...rest] = divisors;
    if (first !== void 0)
      json.multipleOf = first;
    if (rest.length)
      json.allOf = [...json.allOf ?? [], ...rest.map((m) => ({ multipleOf: m }))];
  }
};
var booleanProcessor = (_schema, _ctx, json, _params) => {
  json.type = "boolean";
};
var neverProcessor = (_schema, _ctx, json, _params) => {
  json.not = {};
};
var unknownProcessor = (_schema, _ctx, _json, _params) => {
};
var enumProcessor = (schema, _ctx, json, _params) => {
  const def = schema._zod.def;
  const values = getEnumValues(def.entries);
  if (values.length === 0) {
    json.not = {};
    return;
  }
  if (values.every((v) => typeof v === "number"))
    json.type = "number";
  if (values.every((v) => typeof v === "string"))
    json.type = "string";
  json.enum = values;
};
var literalProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  if (def.values.length === 0) {
    json.not = {};
    return;
  }
  const vals = [];
  for (const val of def.values) {
    if (val === void 0) {
      if (handleUnrepresentable(schema, ctx, json, params, "Literal `undefined` cannot be represented in JSON Schema"))
        return;
    } else if (typeof val === "bigint") {
      if (handleUnrepresentable(schema, ctx, json, params, "BigInt literals cannot be represented in JSON Schema"))
        return;
      vals.push(Number(val));
    } else {
      vals.push(val);
    }
  }
  if (vals.length === 0) {
  } else if (vals.length === 1) {
    const val = vals[0];
    json.type = val === null ? "null" : typeof val;
    if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") {
      json.enum = [val];
    } else {
      json.const = val;
    }
  } else {
    if (vals.every((v) => typeof v === "number"))
      json.type = "number";
    if (vals.every((v) => typeof v === "string"))
      json.type = "string";
    if (vals.every((v) => typeof v === "boolean"))
      json.type = "boolean";
    if (vals.every((v) => v === null))
      json.type = "null";
    json.enum = vals;
  }
};
var customProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Custom types cannot be represented in JSON Schema");
};
var transformProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Transforms cannot be represented in JSON Schema");
};
var arrayProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const { minimum, maximum } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minItems = minimum;
  if (typeof maximum === "number")
    json.maxItems = maximum;
  json.type = "array";
  json.items = processSchema(def.element, ctx, {
    ...params,
    path: [...params.path, "items"]
  });
};
function inputOptin(schema) {
  const def = schema._zod.def;
  if (def.type === "pipe" && def.in._zod.traits.has("$ZodTransform")) {
    return inputOptin(def.out);
  }
  if (def.type === "catch") {
    return inputOptin(def.innerType);
  }
  return schema._zod.optin;
}
var objectProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const shape = def.shape;
  const symbolKeys = Object.getOwnPropertySymbols(shape);
  if (symbolKeys.length && handleUnrepresentable(schema, ctx, json, params, "Symbol keys cannot be represented in JSON Schema")) {
    return;
  }
  json.type = "object";
  json.properties = {};
  for (const key in shape) {
    assignProp(json.properties, key, processSchema(shape[key], ctx, {
      ...params,
      path: [...params.path, "properties", key]
    }));
  }
  const requiredKeys = [];
  for (const key of Object.keys(shape)) {
    const field = def.shape[key];
    if (ctx.io === "input" ? inputOptin(field) === void 0 : field._zod.optout === void 0) {
      requiredKeys.push(key);
    }
  }
  if (requiredKeys.length > 0) {
    json.required = requiredKeys;
  }
  if (def.catchall?._zod.def.type === "never") {
    json.additionalProperties = false;
  } else if (!def.catchall) {
    if (ctx.io === "output")
      json.additionalProperties = false;
  } else if (def.catchall) {
    json.additionalProperties = processSchema(def.catchall, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
};
var unionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const isExclusive = def.inclusive === false;
  const options = def.options.map((x, i) => processSchema(x, ctx, {
    ...params,
    path: [...params.path, isExclusive ? "oneOf" : "anyOf", i]
  }));
  if (isExclusive) {
    json.oneOf = options;
  } else {
    json.anyOf = options;
  }
};
var intersectionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const a = processSchema(def.left, ctx, {
    ...params,
    path: [...params.path, "allOf", 0]
  });
  const b = processSchema(def.right, ctx, {
    ...params,
    path: [...params.path, "allOf", 1]
  });
  const isSimpleIntersection = (val) => "allOf" in val && Object.keys(val).length === 1;
  const allOf = [
    ...isSimpleIntersection(a) ? a.allOf : [a],
    ...isSimpleIntersection(b) ? b.allOf : [b]
  ];
  json.allOf = allOf;
  ctx.intersections.push(allOf);
};
var nullableProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const inner = processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  if (ctx.target === "openapi-3.0") {
    seen.ref = def.innerType;
    json.nullable = true;
  } else {
    json.anyOf = [inner, { type: "null" }];
  }
};
var nonoptionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var UNREPRESENTABLE_DEFAULT = /* @__PURE__ */ Symbol();
function serializeDefaultValue(value, schema, ctx, json, params) {
  let unrepresentable = false;
  const serialized = JSON.stringify(value, (_, val) => {
    if (typeof val !== "bigint")
      return val;
    unrepresentable = true;
    return null;
  });
  if (!unrepresentable)
    return JSON.parse(serialized);
  handleUnrepresentable(schema, ctx, json, params, "BigInt defaults cannot be represented in JSON Schema");
  return UNREPRESENTABLE_DEFAULT;
}
var defaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json.default = value;
};
var prefaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  if (ctx.io !== "input")
    return;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json._prefault = value;
};
var catchProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  let catchValue;
  try {
    catchValue = def.catchValue(void 0);
  } catch {
    handleUnrepresentable(schema, ctx, json, params, "Dynamic catch values are not supported in JSON Schema");
    return;
  }
  json.default = catchValue;
};
var pipeProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  const inIsTransform = def.in._zod.traits.has("$ZodTransform");
  const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
  processSchema(innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = innerType;
};
var readonlyProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  json.readOnly = true;
};
var optionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/classic/errors.js
var _installedErrorProtos = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
function _lazyMethod(proto, key, make) {
  Object.defineProperty(proto, key, {
    configurable: true,
    enumerable: false,
    get() {
      const value = make(this);
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
      return value;
    },
    set(value) {
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
    }
  });
}
var initializer2 = (inst, issues) => {
  $ZodError.init(inst, issues);
  inst.name = "ZodError";
  const proto = Object.getPrototypeOf(inst);
  if (_installedErrorProtos.has(proto))
    return;
  _installedErrorProtos.add(proto);
  _lazyMethod(proto, "format", (self2) => (mapper) => formatError(self2, mapper));
  _lazyMethod(proto, "flatten", (self2) => (mapper) => flattenError(self2, mapper));
  _lazyMethod(proto, "addIssue", (self2) => (issue2) => {
    self2.issues.push(issue2);
    self2.message = JSON.stringify(self2.issues, jsonStringifyReplacer, 2);
  });
  _lazyMethod(proto, "addIssues", (self2) => (issues2) => {
    self2.issues.push(...issues2);
    self2.message = JSON.stringify(self2.issues, jsonStringifyReplacer, 2);
  });
  Object.defineProperty(proto, "isEmpty", {
    configurable: true,
    enumerable: false,
    get() {
      return this.issues.length === 0;
    }
  });
};
var ZodRealError = /* @__PURE__ */ $constructor("ZodError", initializer2, void 0, {
  Parent: Error
});

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/classic/parse.js
var parse = /* @__PURE__ */ _parse(ZodRealError);
var parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
var safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
var safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
var encode = /* @__PURE__ */ _encode(ZodRealError);
var decode = /* @__PURE__ */ _decode(ZodRealError);
var encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
var decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
var safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
var safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
var safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
var safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);

// ../../../../../.local/share/pnpm/store/v11/links/@/zod/4.6.7/4c9f15c99caaca8b83ba8ab68f247a75121c86fb7e498876ed36daccd0f3d3ce/node_modules/zod/v4/classic/schemas.js
function _ensureDefaultLocale() {
  if (!globalConfig.localeError)
    config(en_default());
}
function _ensureDefaultMemoizer() {
  if (!globalConfig.memoizer)
    config({ memoizer: memoizer() });
}
var ZodType = /* @__PURE__ */ $constructor("ZodType", (inst, def) => {
  _ensureDefaultLocale();
  $ZodType.init(inst, def);
  inst.def = def;
  inst.type = def.type;
  return inst;
}, {
  check(...chks) {
    const def = this.def;
    return this.clone(util_exports.mergeDefs(def, {
      checks: [
        ...def.checks ?? [],
        ...chks.map((ch) => typeof ch === "function" ? { _zod: { check: ch, def: { check: "custom" }, onattach: [] } } : ch)
      ]
    }), { parent: true });
  },
  with(...chks) {
    return this.check(...chks);
  },
  clone(def, params) {
    return clone(this, def, params);
  },
  brand() {
    return this;
  },
  register(reg, meta2) {
    reg.add(this, meta2);
    return this;
  },
  refine(check, params) {
    return this.check(refine(check, params));
  },
  superRefine(refinement, params) {
    return this.check(superRefine(refinement, params));
  },
  overwrite(fn) {
    return this.check(_overwrite(fn));
  },
  optional() {
    return optional(this);
  },
  exactOptional() {
    return exactOptional(this);
  },
  nullable() {
    return nullable(this);
  },
  nullish() {
    return optional(nullable(this));
  },
  nonoptional(params) {
    return nonoptional(this, params);
  },
  array() {
    return array(this);
  },
  or(arg) {
    return union([this, arg]);
  },
  and(arg) {
    return intersection(this, arg);
  },
  transform(tx) {
    return pipe(this, transform(tx));
  },
  default(d) {
    return _default(this, d);
  },
  prefault(d) {
    return prefault(this, d);
  },
  catch(params) {
    return _catch(this, params);
  },
  pipe(target) {
    return pipe(this, target);
  },
  readonly() {
    return readonly(this);
  },
  describe(description) {
    const cl = this.clone();
    globalRegistry.add(cl, { description });
    return cl;
  },
  meta(...args) {
    if (args.length === 0)
      return globalRegistry.get(this);
    const cl = this.clone();
    globalRegistry.add(cl, args[0]);
    return cl;
  },
  isOptional() {
    return this.safeParse(void 0).success;
  },
  isNullable() {
    return this.safeParse(null).success;
  },
  apply(fn, ...args) {
    return args.length === 0 ? fn(this) : fn(this, ...args);
  },
  // Overrides core's `~standard` to add `jsonSchema`. Must stay a prototype entry: redefining it per instance demotes instances to dictionary mode.
  get "~standard"() {
    return util_exports.hide(this, "~standard", {
      ...standardProps(this),
      jsonSchema: {
        input: createStandardJSONSchemaMethod(this, "input"),
        output: createStandardJSONSchemaMethod(this, "output")
      }
    });
  },
  set "~standard"(value) {
    util_exports.own(this, "~standard", value);
  },
  parse: function _parse2(data, params) {
    return parse(this, data, params, { callee: _parse2 });
  },
  parseAsync: async function _parseAsync2(data, params) {
    return await parseAsync(this, data, params, { callee: _parseAsync2 });
  },
  safeParse(data, params) {
    return safeParse(this, data, params);
  },
  async safeParseAsync(data, params) {
    return safeParseAsync(this, data, params);
  },
  // `spa` is an alias: same function object as `safeParseAsync`, as before.
  get spa() {
    return this?.safeParseAsync;
  },
  set spa(value) {
    util_exports.own(this, "spa", value);
  },
  validate(data, params) {
    return validate(this, data, params);
  },
  validateAsync(data, params) {
    return validateAsync(this, data, params);
  },
  encode: function _encode2(data, params) {
    return encode(this, data, params, { callee: _encode2 });
  },
  decode: function _decode2(data, params) {
    return decode(this, data, params, { callee: _decode2 });
  },
  encodeAsync: async function _encodeAsync2(data, params) {
    return await encodeAsync(this, data, params, { callee: _encodeAsync2 });
  },
  decodeAsync: async function _decodeAsync2(data, params) {
    return await decodeAsync(this, data, params, { callee: _decodeAsync2 });
  },
  safeEncode(data, params) {
    return safeEncode(this, data, params);
  },
  safeDecode(data, params) {
    return safeDecode(this, data, params);
  },
  async safeEncodeAsync(data, params) {
    return safeEncodeAsync(this, data, params);
  },
  async safeDecodeAsync(data, params) {
    return safeDecodeAsync(this, data, params);
  },
  toJSONSchema(params) {
    return createToJSONSchemaMethod(this, {})(params);
  },
  // Reads through to the registry on every access, so it must not cache.
  get description() {
    return globalRegistry.get(this)?.description;
  },
  // No setter: `schema._def = x` throws, as it did when `_def` was a non-writable own property.
  get _def() {
    return this._zod.def;
  }
});
var _ZodString = /* @__PURE__ */ $constructor(
  "_ZodString",
  (inst, def) => {
    $ZodString.init(inst, def);
    ZodType.init(inst, def);
    inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
  },
  /* @__PURE__ */ util_exports.derived({
    format: (inst) => aggregateChecks(inst).format ?? null,
    minLength: (inst) => aggregateChecks(inst).minimum ?? null,
    maxLength: (inst) => aggregateChecks(inst).maximum ?? null
  }, {
    regex(...args) {
      return this.check(_regex(...args));
    },
    includes(...args) {
      return this.check(_includes(...args));
    },
    startsWith(...args) {
      return this.check(_startsWith(...args));
    },
    endsWith(...args) {
      return this.check(_endsWith(...args));
    },
    min(...args) {
      return this.check(_minLength(...args));
    },
    max(...args) {
      return this.check(_maxLength(...args));
    },
    length(...args) {
      return this.check(_length(...args));
    },
    nonempty(...args) {
      return this.check(_minLength(1, ...args));
    },
    lowercase(params) {
      return this.check(_lowercase(params));
    },
    uppercase(params) {
      return this.check(_uppercase(params));
    },
    trim() {
      return this.check(_trim());
    },
    normalize(...args) {
      return this.check(_normalize(...args));
    },
    toLowerCase() {
      return this.check(_toLowerCase());
    },
    toUpperCase() {
      return this.check(_toUpperCase());
    },
    slugify() {
      return this.check(_slugify());
    }
  })
);
var ZodString = /* @__PURE__ */ $constructor("ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  _ZodString.init(inst, def);
}, {
  email(params) {
    return this.check(_email(ZodEmail, params));
  },
  url(params) {
    return this.check(_url(ZodURL, params));
  },
  jwt(params) {
    return this.check(_jwt(ZodJWT, params));
  },
  emoji(params) {
    return this.check(_emoji2(ZodEmoji, params));
  },
  guid(params) {
    return this.check(_guid(ZodGUID, params));
  },
  uuid(params) {
    return this.check(_uuid(ZodUUID, params));
  },
  uuidv4(params) {
    return this.check(_uuidv4(ZodUUID, params));
  },
  uuidv6(params) {
    return this.check(_uuidv6(ZodUUID, params));
  },
  uuidv7(params) {
    return this.check(_uuidv7(ZodUUID, params));
  },
  nanoid(params) {
    return this.check(_nanoid(ZodNanoID, params));
  },
  cuid(params) {
    return this.check(_cuid(ZodCUID, params));
  },
  cuid2(params) {
    return this.check(_cuid2(ZodCUID2, params));
  },
  ulid(params) {
    return this.check(_ulid(ZodULID, params));
  },
  base64(params) {
    return this.check(_base64(ZodBase64, params));
  },
  base64url(params) {
    return this.check(_base64url(ZodBase64URL, params));
  },
  xid(params) {
    return this.check(_xid(ZodXID, params));
  },
  ksuid(params) {
    return this.check(_ksuid(ZodKSUID, params));
  },
  ipv4(params) {
    return this.check(_ipv4(ZodIPv4, params));
  },
  ipv6(params) {
    return this.check(_ipv6(ZodIPv6, params));
  },
  cidrv4(params) {
    return this.check(_cidrv4(ZodCIDRv4, params));
  },
  cidrv6(params) {
    return this.check(_cidrv6(ZodCIDRv6, params));
  },
  e164(params) {
    return this.check(_e164(ZodE164, params));
  },
  datetime(params) {
    return this.check(_isoDateTime(ZodISODateTime, params));
  },
  date(params) {
    return this.check(_isoDate(ZodISODate, params));
  },
  time(params) {
    return this.check(_isoTime(ZodISOTime, params));
  },
  duration(params) {
    return this.check(_isoDuration(ZodISODuration, params));
  }
});
function string2(params) {
  return _string(ZodString, params);
}
var ZodStringFormat = /* @__PURE__ */ $constructor("ZodStringFormat", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  _ZodString.init(inst, def);
});
var ZodISODateTime = /* @__PURE__ */ $constructor("ZodISODateTime", (inst, def) => {
  $ZodISODateTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODate = /* @__PURE__ */ $constructor("ZodISODate", (inst, def) => {
  $ZodISODate.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISOTime = /* @__PURE__ */ $constructor("ZodISOTime", (inst, def) => {
  $ZodISOTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODuration = /* @__PURE__ */ $constructor("ZodISODuration", (inst, def) => {
  $ZodISODuration.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmail = /* @__PURE__ */ $constructor("ZodEmail", (inst, def) => {
  $ZodEmail.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodGUID = /* @__PURE__ */ $constructor("ZodGUID", (inst, def) => {
  $ZodGUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodUUID = /* @__PURE__ */ $constructor("ZodUUID", (inst, def) => {
  $ZodUUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodURL = /* @__PURE__ */ $constructor("ZodURL", (inst, def) => {
  $ZodURL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmoji = /* @__PURE__ */ $constructor("ZodEmoji", (inst, def) => {
  $ZodEmoji.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNanoID = /* @__PURE__ */ $constructor("ZodNanoID", (inst, def) => {
  $ZodNanoID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID = /* @__PURE__ */ $constructor("ZodCUID", (inst, def) => {
  $ZodCUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID2 = /* @__PURE__ */ $constructor("ZodCUID2", (inst, def) => {
  $ZodCUID2.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodULID = /* @__PURE__ */ $constructor("ZodULID", (inst, def) => {
  $ZodULID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodXID = /* @__PURE__ */ $constructor("ZodXID", (inst, def) => {
  $ZodXID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodKSUID = /* @__PURE__ */ $constructor("ZodKSUID", (inst, def) => {
  $ZodKSUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv4 = /* @__PURE__ */ $constructor("ZodIPv4", (inst, def) => {
  $ZodIPv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv6 = /* @__PURE__ */ $constructor("ZodIPv6", (inst, def) => {
  $ZodIPv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv4 = /* @__PURE__ */ $constructor("ZodCIDRv4", (inst, def) => {
  $ZodCIDRv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv6 = /* @__PURE__ */ $constructor("ZodCIDRv6", (inst, def) => {
  $ZodCIDRv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64 = /* @__PURE__ */ $constructor("ZodBase64", (inst, def) => {
  $ZodBase64.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64URL = /* @__PURE__ */ $constructor("ZodBase64URL", (inst, def) => {
  $ZodBase64URL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodE164 = /* @__PURE__ */ $constructor("ZodE164", (inst, def) => {
  $ZodE164.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodJWT = /* @__PURE__ */ $constructor("ZodJWT", (inst, def) => {
  $ZodJWT.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNumber = /* @__PURE__ */ $constructor(
  "ZodNumber",
  (inst, def) => {
    $ZodNumber.init(inst, def);
    ZodType.init(inst, def);
    inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
    inst.isFinite = true;
  },
  /* @__PURE__ */ util_exports.derived({
    minValue: (inst) => {
      const { minimum, exclusiveMinimum } = aggregateChecks(inst);
      return Math.max(minimum ?? Number.NEGATIVE_INFINITY, exclusiveMinimum ?? Number.NEGATIVE_INFINITY);
    },
    maxValue: (inst) => {
      const { maximum, exclusiveMaximum } = aggregateChecks(inst);
      return Math.min(maximum ?? Number.POSITIVE_INFINITY, exclusiveMaximum ?? Number.POSITIVE_INFINITY);
    },
    isInt: (inst) => {
      const { isInt, multipleOf } = aggregateChecks(inst);
      return !!isInt || !!multipleOf?.some(Number.isSafeInteger);
    },
    format: (inst) => aggregateChecks(inst).format ?? null
  }, {
    gt(value, params) {
      return this.check(_gt(value, params));
    },
    gte(value, params) {
      return this.check(_gte(value, params));
    },
    min(value, params) {
      return this.check(_gte(value, params));
    },
    lt(value, params) {
      return this.check(_lt(value, params));
    },
    lte(value, params) {
      return this.check(_lte(value, params));
    },
    max(value, params) {
      return this.check(_lte(value, params));
    },
    int(params) {
      return this.check(int(params));
    },
    safe(params) {
      return this.check(int(params));
    },
    positive(params) {
      return this.check(_gt(0, params));
    },
    nonnegative(params) {
      return this.check(_gte(0, params));
    },
    negative(params) {
      return this.check(_lt(0, params));
    },
    nonpositive(params) {
      return this.check(_lte(0, params));
    },
    multipleOf(value, params) {
      return this.check(_multipleOf(value, params));
    },
    step(value, params) {
      return this.check(_multipleOf(value, params));
    },
    finite() {
      return this;
    }
  })
);
function number2(params) {
  return _number(ZodNumber, params);
}
var ZodNumberFormat = /* @__PURE__ */ $constructor("ZodNumberFormat", (inst, def) => {
  $ZodNumberFormat.init(inst, def);
  ZodNumber.init(inst, def);
});
function int(params) {
  return _int(ZodNumberFormat, params);
}
var ZodBoolean = /* @__PURE__ */ $constructor("ZodBoolean", (inst, def) => {
  $ZodBoolean.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
});
function boolean2(params) {
  return _boolean(ZodBoolean, params);
}
var ZodUnknown = /* @__PURE__ */ $constructor("ZodUnknown", (inst, def) => {
  $ZodUnknown.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unknownProcessor(inst, ctx, json, params);
});
function unknown() {
  return _unknown(ZodUnknown);
}
var ZodNever = /* @__PURE__ */ $constructor("ZodNever", (inst, def) => {
  $ZodNever.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
});
function never(params) {
  return _never(ZodNever, params);
}
var ZodArray = /* @__PURE__ */ $constructor("ZodArray", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodArray.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
  inst.element = def.element;
}, {
  min(n, params) {
    return this.check(_minLength(n, params));
  },
  nonempty(params) {
    return this.check(_minLength(1, params));
  },
  max(n, params) {
    return this.check(_maxLength(n, params));
  },
  length(n, params) {
    return this.check(_length(n, params));
  },
  unwrap() {
    return this.element;
  }
});
function array(element, params) {
  return _array(ZodArray, element, params);
}
var ZodObject = /* @__PURE__ */ $constructor("ZodObject", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodObjectJIT.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
  util_exports.installLazyProp(inst, "shape", (self2) => self2._zod.def.shape, false);
}, {
  keyof() {
    return _enum(Object.keys(this._zod.def.shape));
  },
  catchall(catchall) {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall }));
  },
  passthrough() {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  loose() {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  strict() {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall: never() }));
  },
  strip() {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall: void 0 }));
  },
  extend(incoming) {
    return util_exports.extend(this, incoming);
  },
  safeExtend(incoming) {
    return util_exports.safeExtend(this, incoming);
  },
  merge(other) {
    return util_exports.merge(this, other);
  },
  pick(mask) {
    return util_exports.pick(this, mask);
  },
  omit(mask) {
    return util_exports.omit(this, mask);
  },
  partial(...args) {
    return util_exports.partial(ZodOptional, this, args[0]);
  },
  exactPartial(...args) {
    return util_exports.partial(ZodExactOptional, this, args[0], "exactPartial");
  },
  required(...args) {
    return util_exports.required(ZodNonOptional, this, args[0]);
  }
});
function object(shape, params) {
  const def = {
    type: "object",
    shape: shape ?? {},
    ...util_exports.normalizeParams(params)
  };
  return new ZodObject(def);
}
var ZodUnion = /* @__PURE__ */ $constructor("ZodUnion", (inst, def) => {
  $ZodUnion.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
  inst.options = def.options;
});
function union(options, params) {
  return new ZodUnion({
    type: "union",
    options,
    ...util_exports.normalizeParams(params)
  });
}
var ZodIntersection = /* @__PURE__ */ $constructor("ZodIntersection", (inst, def) => {
  $ZodIntersection.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
});
function intersection(left, right) {
  return new ZodIntersection({
    type: "intersection",
    left,
    right
  });
}
var ZodEnum = /* @__PURE__ */ $constructor("ZodEnum", (inst, def) => {
  $ZodEnum.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
  inst.enum = def.entries;
  inst.options = [...inst._zod.values];
  const keys = new Set(Object.keys(def.entries));
  inst.extract = (values, params) => {
    const newEntries = {};
    for (const value of values) {
      if (keys.has(value)) {
        newEntries[value] = def.entries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...util_exports.normalizeParams(params),
      entries: newEntries
    });
  };
  inst.exclude = (values, params) => {
    const newEntries = { ...def.entries };
    for (const value of values) {
      if (keys.has(value)) {
        delete newEntries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...util_exports.normalizeParams(params),
      entries: newEntries
    });
  };
});
function _enum(values, params) {
  const entries = Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values;
  return new ZodEnum({
    type: "enum",
    entries,
    ...util_exports.normalizeParams(params)
  });
}
var ZodLiteral = /* @__PURE__ */ $constructor("ZodLiteral", (inst, def) => {
  $ZodLiteral.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
  inst.values = new Set(def.values);
  Object.defineProperty(inst, "value", {
    get() {
      if (def.values.length > 1) {
        throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
      }
      return def.values[0];
    }
  });
});
function literal(value, params) {
  return new ZodLiteral({
    type: "literal",
    values: Array.isArray(value) ? value : [value],
    ...util_exports.normalizeParams(params)
  });
}
var ZodTransform = /* @__PURE__ */ $constructor("ZodTransform", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodTransform.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
  inst._zod.parse = (payload, _ctx) => {
    if (_ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(util_exports.issue(issue2, payload.value, def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = inst);
        payload.issues.push(util_exports.issue(_issue));
      }
    };
    const output = def.transform(payload.value, payload);
    if (output instanceof Promise) {
      return output.then((output2) => {
        payload.value = output2;
        return payload;
      });
    }
    payload.value = output;
    return payload;
  };
});
function transform(fn) {
  return new ZodTransform({
    type: "transform",
    transform: fn
  });
}
var ZodOptional = /* @__PURE__ */ $constructor("ZodOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function optional(innerType) {
  return new ZodOptional({
    type: "optional",
    innerType
  });
}
var ZodExactOptional = /* @__PURE__ */ $constructor("ZodExactOptional", (inst, def) => {
  $ZodExactOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function exactOptional(innerType) {
  return new ZodExactOptional({
    type: "optional",
    innerType
  });
}
var ZodNullable = /* @__PURE__ */ $constructor("ZodNullable", (inst, def) => {
  $ZodNullable.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
  return new ZodNullable({
    type: "nullable",
    innerType
  });
}
var ZodDefault = /* @__PURE__ */ $constructor("ZodDefault", (inst, def) => {
  $ZodDefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
  return new ZodDefault({
    type: "default",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : util_exports.shallowClone(defaultValue);
    }
  });
}
var ZodPrefault = /* @__PURE__ */ $constructor("ZodPrefault", (inst, def) => {
  $ZodPrefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
  return new ZodPrefault({
    type: "prefault",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : util_exports.shallowClone(defaultValue);
    }
  });
}
var ZodNonOptional = /* @__PURE__ */ $constructor("ZodNonOptional", (inst, def) => {
  $ZodNonOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
  return new ZodNonOptional({
    type: "nonoptional",
    innerType,
    ...util_exports.normalizeParams(params)
  });
}
var ZodCatch = /* @__PURE__ */ $constructor("ZodCatch", (inst, def) => {
  $ZodCatch.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
  return new ZodCatch({
    type: "catch",
    innerType,
    catchValue: typeof catchValue === "function" ? catchValue : util_exports.constantCatch(catchValue)
  });
}
var ZodPipe = /* @__PURE__ */ $constructor("ZodPipe", (inst, def) => {
  $ZodPipe.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
  inst.in = def.in;
  inst.out = def.out;
});
function pipe(in_, out) {
  return new ZodPipe({
    type: "pipe",
    in: in_,
    out
    // ...util.normalizeParams(params),
  });
}
var ZodReadonly = /* @__PURE__ */ $constructor("ZodReadonly", (inst, def) => {
  $ZodReadonly.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function readonly(innerType) {
  return new ZodReadonly({
    type: "readonly",
    innerType
  });
}
var ZodCustom = /* @__PURE__ */ $constructor("ZodCustom", (inst, def) => {
  $ZodCustom.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
});
function refine(fn, _params = {}) {
  return _refine(ZodCustom, fn, _params);
}
function superRefine(fn, params) {
  return _superRefine(fn, params);
}

// src/shared/schema/lazy-zod-schema.ts
var zodGlobals = globalThis;
function enableZodJitlessForBunAot() {
  const existing = zodGlobals.__zod_globalConfig;
  if (typeof existing === "object" && existing !== null) {
    existing.jitless = true;
  } else {
    zodGlobals.__zod_globalConfig = { jitless: true };
  }
}
if (typeof __ORCA_BUN_AOT__ === "boolean" && __ORCA_BUN_AOT__) {
  enableZodJitlessForBunAot();
}
function isZodGlobalRegistryLike(value) {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "get") === "function" && typeof Reflect.get(value, "add") === "function";
}
function getZodGlobalRegistry() {
  const candidate = zodGlobals.__zod_globalRegistry;
  return isZodGlobalRegistryLike(candidate) ? candidate : void 0;
}
var lazyResolvers = /* @__PURE__ */ new WeakMap();
// @__NO_SIDE_EFFECTS__
function lazyZodSchema(factory) {
  let materialized;
  let maskedInternals;
  const resolve = () => {
    if (materialized === void 0) {
      materialized = factory();
      const registry2 = getZodGlobalRegistry();
      const meta2 = registry2?.get(materialized);
      if (meta2 !== void 0) {
        registry2?.add(proxy, meta2);
      }
    }
    return materialized;
  };
  const internals = (schema) => {
    if (maskedInternals === void 0) {
      maskedInternals = new Proxy(schema._zod, {
        get(target, prop) {
          if (prop === "processJSONSchema") {
            return void 0;
          }
          return target[prop];
        },
        has(target, prop) {
          return prop === "processJSONSchema" ? false : Reflect.has(target, prop);
        }
      });
    }
    return maskedInternals;
  };
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        const schema = resolve();
        if (prop === "_zod") {
          return internals(schema);
        }
        const value = schema[prop];
        return typeof value === "function" ? value.bind(schema) : value;
      },
      has(_target, prop) {
        return Reflect.has(resolve(), prop);
      },
      ownKeys() {
        return Reflect.ownKeys(resolve());
      },
      getOwnPropertyDescriptor(_target, prop) {
        const descriptor = Reflect.getOwnPropertyDescriptor(resolve(), prop);
        return descriptor ? { ...descriptor, configurable: true } : void 0;
      },
      getPrototypeOf() {
        return Reflect.getPrototypeOf(resolve());
      }
    }
  );
  lazyResolvers.set(proxy, resolve);
  return proxy;
}

// src/shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract.ts
var PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY = "pairing.paired-desktop-mobile-offers.v1";
var DesktopOpenMobilePairingParamsSchema = lazyZodSchema(
  () => object({ environmentId: string2().min(1).max(256).optional() }).strict()
);
var PairedDesktopCreateMobileOfferParamsSchema = lazyZodSchema(
  () => object({
    connectionMode: _enum(["automatic", "local-only"]),
    rotate: boolean2().optional()
  }).strict()
);
var PairedDesktopRevokeMobileParamsSchema = lazyZodSchema(
  () => object({ deviceId: string2().min(1).max(256) }).strict()
);

// src/shared/remote-runtime/pairing/delegated-mobile-device-contract.ts
var DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY = "pairing.delegated-mobile-devices.v1";
var DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY = "pairing.delegated-mobile-devices-origin.v1";
var DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY = "pairing.delegated-runtime-devices.v1";
var DELEGATED_MOBILE_DEVICE_SYNC_MAX_PHONES = 32;
var DELEGATED_PHONE_NAME_MAX_CHARS = 128;
var DelegatedPhoneSchema = lazyZodSchema(
  () => object({
    phoneKey: string2().min(1).max(128),
    name: string2().min(1).max(DELEGATED_PHONE_NAME_MAX_CHARS),
    // A paired desktop/web client relayed to this host; absent means a phone.
    scope: literal("runtime").optional(),
    // A browser session of that client: the host marks its child so desktop-only gates refuse it.
    browser: literal(true).optional()
  }).strict()
);
var DelegatedMobileDeviceSyncParamsSchema = lazyZodSchema(
  () => object({
    phones: array(DelegatedPhoneSchema).max(DELEGATED_MOBILE_DEVICE_SYNC_MAX_PHONES).refine((phones) => new Set(phones.map((phone) => phone.phoneKey)).size === phones.length, {
      message: "duplicate phoneKey"
    }),
    // The syncing desktop installation: only its phones are dropped, whichever row minted them.
    clientInstanceId: string2().min(1).max(128).optional()
  }).strict()
);

// src/shared/remote-runtime/pairing/delegated-phone-server-offer-contract.ts
var DELEGATED_PHONE_SERVER_OFFER_RUNTIME_CAPABILITY = "pairing.delegated-phone-server-offers.v1";
var DelegatedPhoneServerOfferParamsSchema = lazyZodSchema(
  () => object({
    // Stamped by the relaying desktop from the phone's own pairing there; absent means LAN only.
    connectionMode: _enum(["automatic", "local-only"]).optional()
  }).strict()
);

// src/shared/remote-runtime/relay/mobile-desktop-relay-contract.ts
var MOBILE_RELAY_REDEEM_REFUSAL_CAPABILITY = "mobile.relay-redeem-refusal.v1";
var MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY = "mobile.desktop-relay.v1";
var MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY = "mobile.relay-peer-binding.v1";
var MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY = "mobile.relay-host-worktree-deltas.v1";
var MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY = "mobile.relay-hosts-changed-event.v1";
var MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY = "mobile.relay-host-rows-changed-event.v1";
var MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY = "mobile.relay-host-rows-server-delta.v1";
var MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY = "mobile.relay-host-rows-too-large.v1";
var MOBILE_RELAY_RUNTIME_CAPABILITIES = [
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_PHONE_SERVER_OFFER_RUNTIME_CAPABILITY,
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
  MOBILE_RELAY_PEER_BINDING_RUNTIME_CAPABILITY,
  MOBILE_RELAY_REDEEM_REFUSAL_CAPABILITY,
  MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  // Why: the main-owned paired-server rows producer still reads full lists and never marks a server too
  // large, so those builds claim neither.
  ...ORCA_SIDEBAR_INPUTS_IS_MAIN ? [] : [
    MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY,
    MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY
  ]
];

// src/shared/remote-runtime/protocol/mobile-runtime-capabilities.ts
var NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY = "notifications.remote-push.v1";
var THREAD_SNOOZE_RUNTIME_CAPABILITY = "notifications.thread-snooze.v1";
var NOTIFICATIONS_PUSH_COVERAGE_RUNTIME_CAPABILITY = "notifications.push-coverage.v1";
var MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY = "mobile.project-admission.v1";
var MOBILE_CLONE_CANCEL_RUNTIME_CAPABILITY = "mobile.clone-cancel.v1";
var MOBILE_PROJECTLESS_THREADS_RUNTIME_CAPABILITY = "mobile.projectless-threads.v1";
var MOBILE_RUNTIME_CAPABILITIES = [
  "mobile.tasks.v1",
  "mobile.task-folders.v1",
  MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY,
  MOBILE_CLONE_CANCEL_RUNTIME_CAPABILITY,
  MOBILE_PROJECTLESS_THREADS_RUNTIME_CAPABILITY,
  NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY,
  THREAD_SNOOZE_RUNTIME_CAPABILITY,
  NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY,
  NOTIFICATIONS_PUSH_COVERAGE_RUNTIME_CAPABILITY,
  PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY,
  ...MOBILE_RELAY_RUNTIME_CAPABILITIES
];

// src/shared/github/attachments/image-attachment.ts
var GITHUB_IMAGE_ATTACHMENT_CAPABILITY = "github.image-attachments.v1";
var GITHUB_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

// src/shared/jira/jira-agent-capability.ts
var JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY = "jira.agent-access.v1";

// src/shared/jira/jira-attachment-image.ts
var JIRA_IMAGE_CAPABILITY = "jira.attachment-images.v1";
var JIRA_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
var JIRA_IMAGE_CHUNK_BYTES = 64 * 1024;

// src/shared/jira/jira-detail-capabilities.ts
var JIRA_ISSUE_SUMMARY_RUNTIME_CAPABILITY = "jira.issue-summary-generation.v1";
var JIRA_USER_FIELDS_RUNTIME_CAPABILITY = "jira.user-fields.v1";
var JIRA_TRANSITION_FIELDS_RUNTIME_CAPABILITY = "jira.transition-fields.v1";
var JIRA_CURRENT_SPRINT_RUNTIME_CAPABILITY = "jira.current-sprint.v1";
var JIRA_DETAIL_RUNTIME_CAPABILITIES = [
  JIRA_USER_FIELDS_RUNTIME_CAPABILITY,
  JIRA_IMAGE_CAPABILITY,
  JIRA_ISSUE_SUMMARY_RUNTIME_CAPABILITY
];

// src/shared/jira/jira-quick-filters.ts
var JIRA_STATUS_FILTER_RUNTIME_CAPABILITY = "jira.issue-list-statuses.v1";

// src/shared/jira/jira-saved-filter-capability.ts
var JIRA_SAVED_FILTER_RUNTIME_CAPABILITY = "jira.saved-filter-state.v1";

// src/shared/work-items/task-source-runtime-capabilities.ts
var TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY = "task-source-context.v1";
var GITHUB_CANONICAL_DETAILS_RUNTIME_CAPABILITY = "github.canonical-details.v1";
var GITHUB_EXACT_DETAILS_READ_INTENT_RUNTIME_CAPABILITY = "github.exact-details-read-intent.v1";
var GITHUB_ACCOUNT_EXPECTATION_RUNTIME_CAPABILITY = "github.account-expectation.v1";
var LINEAR_ISSUE_ATTRIBUTE_FILTER_RUNTIME_CAPABILITY = "linear.issue-attribute-filter.v1";
var LINEAR_ISSUE_LIST_TEAM_FILTER_RUNTIME_CAPABILITY = "linear.issue-list-team-filter.v1";
var JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY = "jira.mobile-connect.v1";
var TASK_SOURCE_RUNTIME_CAPABILITIES = [
  TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY,
  GITHUB_CANONICAL_DETAILS_RUNTIME_CAPABILITY,
  GITHUB_EXACT_DETAILS_READ_INTENT_RUNTIME_CAPABILITY,
  GITHUB_ACCOUNT_EXPECTATION_RUNTIME_CAPABILITY,
  GITHUB_IMAGE_ATTACHMENT_CAPABILITY,
  LINEAR_ISSUE_ATTRIBUTE_FILTER_RUNTIME_CAPABILITY,
  LINEAR_ISSUE_LIST_TEAM_FILTER_RUNTIME_CAPABILITY,
  JIRA_TRANSITION_FIELDS_RUNTIME_CAPABILITY,
  JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY,
  JIRA_CURRENT_SPRINT_RUNTIME_CAPABILITY,
  ...JIRA_DETAIL_RUNTIME_CAPABILITIES,
  JIRA_SAVED_FILTER_RUNTIME_CAPABILITY,
  JIRA_STATUS_FILTER_RUNTIME_CAPABILITY,
  JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY
];

// src/shared/terminal/runtime-policy/terminal-limit-policy.ts
var TERMINAL_LIMIT_RUNTIME_CAPABILITY = "terminal.limit-policy.v1";

// src/shared/text/utf8-byte-limits.ts
var MAX_UTF8_SCRATCH_BYTES = 1024 * 1024;
var utf8Encoder = new TextEncoder();
var utf8Scratch = new Uint8Array(0);

// src/shared/clipboard/clipboard-text.ts
var CLIPBOARD_TEXT_READ_MAX_BYTES = 16 * 1024 * 1024;
var CLIPBOARD_TEXT_WRITE_MAX_BYTES = 16 * 1024 * 1024;
var CLIPBOARD_TEXT_MEASURE_YIELD_CODE_UNITS = 256 * 1024;

// src/shared/terminal/input/terminal-input.ts
var TERMINAL_INPUT_CHUNK_MAX_BYTES = 16 * 1024;
var TERMINAL_INPUT_MAX_BYTES = 16 * 1024 * 1024;

// src/shared/terminal/input/terminal-ordered-input.ts
var TERMINAL_ORDERED_INPUT_CAPABILITY = "terminal.ordered-input.v1";
var TERMINAL_ORDERED_INPUT_MAX_BYTES = TERMINAL_INPUT_MAX_BYTES + 1024 * 1024;
var TERMINAL_ORDERED_INPUT_HOST_MAX_BYTES = 64 * 1024 * 1024;

// src/shared/program-status/protocol.ts
var PROGRAM_STATUS_OSC_PREFIX = "\x1B]7501;";
var PROGRAM_STATUS_RUNTIME_CAPABILITY = "terminal.program-status.v1";
var PROGRAM_STATUS_STATES = ["idle", "working", "done", "blocked", "error"];
var PROGRAM_STATUS_KINDS = ["permission", "question", "auth"];
var PROGRAM_STATUS_QUERY_REPLY = `${PROGRAM_STATUS_OSC_PREFIX}?:states=${PROGRAM_STATUS_STATES.join(",")}:kinds=${PROGRAM_STATUS_KINDS.join(",")}\x1B\\`;
var utf8Decoder = new TextDecoder("utf-8", { fatal: true });

// src/shared/terminal/runtime-policy/terminal-runtime-capabilities.ts
var TERMINAL_QUERY_REPLY_INPUT_RUNTIME_CAPABILITY = "terminal.query-reply-input.v1";
var TERMINAL_PROMPT_DELIVERY_RUNTIME_CAPABILITY = "terminal.prompt-delivery.v1";
var TERMINAL_PAIRED_PARKING_RUNTIME_CAPABILITY = "terminal.paired-parking.v1";
var AGENT_STATUS_TURN_END_RUNTIME_CAPABILITY = "agent-status.turn-ended-at.v1";
var TERMINAL_SPAWN_INTENT_RUNTIME_CAPABILITY = "terminal.spawn-intent.v1";
var TERMINAL_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY = "terminal.create-idempotency.v2";
var TERMINAL_CREATE_SHELL_SELECTION_RUNTIME_CAPABILITY = "terminal.create-shell-selection.v1";
var TERMINAL_SPLIT_RETRY_RUNTIME_CAPABILITY = "terminal.split-retry.v1";
var TERMINAL_SEND_APPROVAL_GUARD_RUNTIME_CAPABILITY = "terminal.send-approval-guard.v1";
var TERMINAL_AGENT_STATUS_NO_RETRY_RUNTIME_CAPABILITY = "terminal.agent-status-no-retry.v1";
var TERMINAL_RUNTIME_CAPABILITIES = [
  TERMINAL_ORDERED_INPUT_CAPABILITY,
  TERMINAL_LIMIT_RUNTIME_CAPABILITY,
  "terminal.binary-stream.v1",
  PROGRAM_STATUS_RUNTIME_CAPABILITY,
  "terminal.multiplex.v1",
  TERMINAL_QUERY_REPLY_INPUT_RUNTIME_CAPABILITY,
  TERMINAL_PROMPT_DELIVERY_RUNTIME_CAPABILITY,
  TERMINAL_PAIRED_PARKING_RUNTIME_CAPABILITY,
  AGENT_STATUS_TURN_END_RUNTIME_CAPABILITY,
  TERMINAL_SPAWN_INTENT_RUNTIME_CAPABILITY,
  ...TERMINAL_QUICK_COMMAND_RUNTIME_CAPABILITIES,
  TERMINAL_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  TERMINAL_CREATE_SHELL_SELECTION_RUNTIME_CAPABILITY,
  TERMINAL_SPLIT_RETRY_RUNTIME_CAPABILITY,
  TERMINAL_SEND_APPROVAL_GUARD_RUNTIME_CAPABILITY,
  TERMINAL_AGENT_STATUS_NO_RETRY_RUNTIME_CAPABILITY
];

// src/shared/remote-runtime/protocol/protocol-version.ts
var NATIVE_REMOTE_RUNTIME_CLIENT_CAPABILITIES = [
  SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY,
  AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
  WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
  REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
  REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
  ...AUTOMATION_RUNTIME_CLIENT_CAPABILITIES,
  AGENT_LAUNCH_RUNTIME_CAPABILITY
];

// src/shared/worktree/metadata/workspace-unread-raise-capability.ts
var WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY = "workspace-unread.host-raises.v1";

// src/shared/host-copy/google-host-copy.ts
var GOOGLE_HOST_COPY = {
  googleSignInNetwork: "Orca couldn\u2019t reach Google from this computer. Check your VPN, proxy or HTTPS inspection, then try again.",
  googleSignInInvalidClient: "Google rejected this app\u2019s client secret. Download the client file again and import it in Orca.",
  googleSignInInvalidGrant: "Google says this sign-in was already used or has expired. Start again in Orca.",
  googleSignInRefused: "Google didn\u2019t finish the sign-in. Start again in Orca.",
  googleSignInNoAccount: "Google didn\u2019t say which account signed in. Try again.",
  googleSignInNoRefreshToken: "Google didn\u2019t return a lasting sign-in. Try again.",
  googleSignInSaveFailed: "Orca couldn\u2019t save the Google account on this computer. Try again.",
  googleSignInExpired: "The Google sign-in expired. Start again in Orca.",
  googleSignInCancelled: "The Google sign-in was cancelled.",
  googleSignInPortUnavailable: "Orca couldn't open a local port for Google to return to.",
  googleSignInFailed: "The Google sign-in failed. Start again in Orca.",
  googleSignInNotStarted: "The Google sign-in did not start.",
  // `{{page}}` is GOOGLE_CREDENTIALS_PAGE, which every reader fills from its own copy of the constant.
  desktopClientSteps: 'In Google Cloud Console, open Credentials ({{page}}), choose Create credentials \u203A OAuth client ID \u203A Desktop app, then click Download JSON in the "OAuth client created" dialog.',
  // `{{steps}}` is desktopClientSteps, which every reader fills in its own language.
  googleClientFileTooLarge: "This file is too large to be a Google client file. {{steps}}",
  googleClientFileNotJson: "This isn't a Google client file (it isn't JSON). {{steps}}",
  googleClientFileNotClient: "This isn't a Google client file. {{steps}}",
  googleClientFileServiceAccount: "This is a service-account key, which can't sign a person in. Choose a Desktop app client instead. {{steps}}",
  googleClientFileSavedSignIn: "This is a saved Google sign-in, not a client file. Don't share it; Orca signs you in itself. {{steps}}",
  googleClientFileWebClient: "This is a Web app client. Choose a Desktop app client. {{steps}}",
  googleClientFileNotOAuth: "This isn't a Google OAuth client file. {{steps}}",
  googleClientFileNoSecret: "This Desktop app client file has no client secret. Google includes it only in the file you download right after creating a client. {{steps}}",
  googleClientFileDamaged: "This Desktop app client file is damaged. {{steps}}",
  googleReadinessUnreachable: "Couldn't reach Google."
};

// src/shared/google/google-connect-types.ts
var GOOGLE_TRIGGERS_RUNTIME_CAPABILITY = "google.triggers.v1";
var GOOGLE_SIGN_IN_EXPIRED = GOOGLE_HOST_COPY.googleSignInExpired;

// src/shared/remote-runtime/e2ee/paired-e2ee-compressed-frame.ts
var COMPRESSED_FRAMES_CLIENT_CAPABILITY = "transport.compressed-frames.v1";
function compressedFramesDisabled() {
  return typeof process !== "undefined" && process.env?.ORCA_DISABLE_MOBILE_COMPRESSED_FRAMES === "1";
}
var COMPRESSED_FRAME_KIND = 122;
var COMPRESSED_FRAME_HEADER_BYTES = 6;
var PAYLOAD_KIND_BYTES = { text: 1, binary: 2 };
function readCompressedFrame(frame) {
  if (frame.byteLength < COMPRESSED_FRAME_HEADER_BYTES || frame[0] !== COMPRESSED_FRAME_KIND) {
    return null;
  }
  const payloadKind = frame[1] === PAYLOAD_KIND_BYTES.text ? "text" : frame[1] === PAYLOAD_KIND_BYTES.binary ? "binary" : null;
  if (!payloadKind) {
    return null;
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  return {
    payloadKind,
    inflatedByteLength: view.getUint32(2, true),
    gzipped: frame.subarray(COMPRESSED_FRAME_HEADER_BYTES)
  };
}
function inflateCompressedFrame(frame, codec) {
  const compressed = readCompressedFrame(frame);
  if (!compressed) {
    return null;
  }
  const { payloadKind, inflatedByteLength, gzipped } = compressed;
  const maxBytes = payloadKind === "text" ? REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES : REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES;
  if (inflatedByteLength > maxBytes) {
    throw new Error(`Compressed frame claims ${inflatedByteLength} bytes`);
  }
  const bytes = codec.gunzip(gzipped, inflatedByteLength + 1);
  if (bytes.byteLength !== inflatedByteLength) {
    throw new Error("Compressed frame inflated to an unexpected length");
  }
  return payloadKind === "binary" ? { kind: "binary", bytes } : { kind: "text", text: codec.decodeUtf8(bytes) };
}

// src/shared/remote-runtime/remote-runtime-client-capabilities.ts
function remoteRuntimeClientCapabilities(additionalCapabilities = []) {
  return Array.from(
    /* @__PURE__ */ new Set([
      AGENT_SESSION_BACKGROUND_TASK_STOP_CAPABILITY,
      AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY,
      // Reads Gmail and Calendar automation rules without crashing.
      GOOGLE_TRIGGERS_RUNTIME_CAPABILITY,
      AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
      AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY,
      AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY,
      AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY,
      AGENT_SESSION_TURN_ITEM_CAPABILITY,
      SESSION_TAB_CLOSE_INTENT_RUNTIME_CAPABILITY,
      SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY,
      AGENT_SESSION_BOUNDARY_RUNTIME_CAPABILITY,
      SKILL_INSTALL_RESULT_V2_CAPABILITY,
      WORKTREE_GITHUB_PR_SUPPRESSION_RUNTIME_CAPABILITY,
      WORKTREE_VISIBILITY_DEFAULTS_RUNTIME_CAPABILITY,
      WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
      AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
      REPO_SEARCH_QUALIFIED_REFS_RUNTIME_CAPABILITY,
      REPO_SEARCH_CANONICAL_REFS_RUNTIME_CAPABILITY,
      TERMINAL_QUICK_COMMAND_LONG_PROMPTS_RUNTIME_CAPABILITY,
      TERMINAL_QUICK_COMMAND_LARGE_LISTS_RUNTIME_CAPABILITY,
      // Reads Waiting items; without it the host shows them as In progress.
      BOTS_ITEM_WAITING_CAPABILITY,
      BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY,
      // Draws items' wait_ended events; without it the host leaves them out.
      ITEM_WAIT_ENDED_CAPABILITY,
      // Draws items' reassigned events on paired desktop/CLI; mobile gates separately until supported.
      BOTS_ITEM_REASSIGN_CAPABILITY,
      // Renders Discord/Telegram/Lark/iMessage chat origins; without it the host sends `side`.
      BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY,
      // Switch point: every desktop socket, browser hosting's included, leaves the unread flag to
      // a host that raises it.
      ...ORCA_SIDEBAR_INPUTS_IS_MAIN ? [WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY] : [],
      // Every client sending this list inflates (desktop/CLI: remote-runtime-sealed-frame; mobile: its channel).
      ...compressedFramesDisabled() ? [] : [COMPRESSED_FRAMES_CLIENT_CAPABILITY],
      ...additionalCapabilities
    ])
  );
}

// src/shared/terminal/pty/lifecycle/host-pane-respawn-capability.ts
var TERMINAL_HOST_PANE_RESPAWN_CLIENT_CAPABILITY = "terminal.host-pane-respawn.v1";

// src/shared/remote-runtime/rpc/runtime-rpc-staged-reply.ts
var RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY = "rpc.staged-reply.v1";
var RUNTIME_RPC_MAX_STAGED_REPLY_BYTES = 64 * 1024 * 1024;
var RUNTIME_RPC_STAGED_REPLY_PART_CHARS = 1024 * 1024;
var RuntimeRpcStagedReplyHandleSchema = lazyZodSchema(
  () => object({
    replyId: string2().min(1),
    length: number2().int().positive().max(RUNTIME_RPC_MAX_STAGED_REPLY_BYTES),
    // Surrogate-safe part offsets allow new clients to fetch non-final parts in parallel; older clients ignore it.
    partOffsets: array(number2().int().nonnegative().max(RUNTIME_RPC_MAX_STAGED_REPLY_BYTES)).max(Math.ceil(RUNTIME_RPC_MAX_STAGED_REPLY_BYTES / RUNTIME_RPC_STAGED_REPLY_PART_CHARS) + 2).optional()
  })
);
var RuntimeRpcCallInPartsParamsSchema = lazyZodSchema(
  () => object({
    method: string2().min(1),
    params: unknown().optional()
  })
);
var RuntimeRpcReadStagedReplyParamsSchema = lazyZodSchema(
  () => object({
    replyId: string2(),
    offset: number2().int().nonnegative()
  })
);

// mobile/src/transport/connection/mobile-runtime-client-capabilities.ts
var MOBILE_RUNTIME_CLIENT_CAPABILITIES = remoteRuntimeClientCapabilities([
  AGENT_SESSION_COMMANDS_ON_REQUEST_CAPABILITY,
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
  AGENT_SESSION_PENDING_SEND_RESULT_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_HOLD_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  // Render every registered host agent so new agents remain usable without a phone release.
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
  // Render Pi dialogs through existing approval/question cards.
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  // The model picker reads an options report with no model (OMP, or a chat at rest) as unknown.
  AGENT_SESSION_OPTIONAL_MODEL_CLIENT_CAPABILITY,
  SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY,
  // Opts into the typed turn record; without it the host sends the legacy status carrier.
  AGENT_SESSION_TURN_ITEM_CAPABILITY,
  // Advertise both structured and terminal launch support so the host may choose either outcome.
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  // Reads a listed launch tab with no terminal yet as not started, so the host may show it early.
  AGENT_LAUNCH_UNSTARTED_TAB_CLIENT_CAPABILITY,
  // Reads `agent_launch_tab_closed` (a user closed its tab, which stopped it) as a definite answer.
  AGENT_LAUNCH_TAB_CLOSED_CLIENT_CAPABILITY,
  // Native chat offers no Stop for a turn the host restored but could not confirm.
  AGENT_STATUS_RESTORED_UNCONFIRMED_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_IMAGE_CARDS_CLIENT_CAPABILITY,
  // The session view follows a tab's terminal handle, so a pane the host restarts shows its new terminal.
  TERMINAL_HOST_PANE_RESPAWN_CLIENT_CAPABILITY,
  // Makes this connection eligible for the desktop's relay host list and row watches, so Home Bots'
  // relay list stays live on relayHostsChanged.
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  // Every socket this list is sent on reads frames through MobileE2EEV2PhysicalChannel, which inflates them.
  COMPRESSED_FRAMES_CLIENT_CAPABILITY,
  // Mobile History has no depth footer, so a host may list each chat once.
  AI_VAULT_CHAT_ROWS_CLIENT_CAPABILITY,
  // The logical client reads a reply over one frame in parts, e.g. a large desktop's worktree.ps.
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY,
  // Re-checks agent CLIs on agentCliUpdateFinished, so mid-update checks need not wait on the host.
  AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY
]);

// mobile/src/transport/rpc/rpc-delivery-ambiguity.ts
var deliveryUnknownErrors = /* @__PURE__ */ new WeakSet();
function isRpcDeliveryUnknown(error2) {
  return error2 instanceof Error && deliveryUnknownErrors.has(error2);
}

// mobile/src/terminal/output-flow/terminal-write-coalescer.ts
var TERMINAL_WRITE_MAX_PENDING_UNITS = 512 * 1024;

// mobile/src/terminal/output-flow/terminal-output-ack.ts
var ACK_BATCH_UNITS = 128 * 1024;
var ACK_DELAY_MS = 250;
function createTerminalOutputAck(args) {
  const asks = args.terminal?.writeWithParseAck !== void 0;
  let streamToken = null;
  let parsedUnits = 0;
  let flushTimer = null;
  const cancelFlushTimer = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };
  const armFlush = () => {
    if (flushTimer === null) {
      flushTimer = setTimeout(flush, ACK_DELAY_MS);
    }
  };
  function flush() {
    cancelFlushTimer();
    if (streamToken !== null && parsedUnits > 0 && args.isCurrent()) {
      const params = { streamToken, units: parsedUnits };
      void args.client.sendRequest("terminal.ackOutput", params).catch((error2) => {
        if (!isRpcDeliveryUnknown(error2) && params.streamToken === streamToken) {
          parsedUnits += params.units;
          armFlush();
        }
      });
    }
    parsedUnits = 0;
  }
  return {
    capabilities: asks ? { ...args.capabilities, outputAck: 1 } : args.capabilities,
    start(subscribed) {
      cancelFlushTimer();
      parsedUnits = 0;
      streamToken = asks && subscribed.outputAck === true && typeof subscribed.streamToken === "string" ? subscribed.streamToken : null;
    },
    owe(event2) {
      const units = typeof event2.chunk === "string" ? event2.chunk.length : 0;
      if (streamToken === null || event2.type !== "data" || units === 0) {
        return null;
      }
      const owedToken = streamToken;
      return () => {
        if (owedToken !== streamToken) {
          return;
        }
        parsedUnits += units;
        if (parsedUnits >= ACK_BATCH_UNITS) {
          flush();
        } else {
          armFlush();
        }
      };
    }
  };
}

// mobile/src/terminal/session/streaming/terminal-stream-resume.ts
var TerminalResumeState = class {
  positions = /* @__PURE__ */ new Map();
  catchingUp = /* @__PURE__ */ new Set();
  // Live streams whose position would be kept if they stopped now.
  resumable = /* @__PURE__ */ new Set();
  listeners = /* @__PURE__ */ new Set();
  take(handle2) {
    const position = this.positions.get(handle2) ?? null;
    this.positions.delete(handle2);
    return position;
  }
  save(handle2, position) {
    this.positions.set(handle2, position);
  }
  /** The xterm lost what it showed (document reload, iOS foreground repaint, cache clear). */
  forget(handle2) {
    if (handle2 === void 0) {
      this.positions.clear();
    } else {
      this.positions.delete(handle2);
    }
  }
  holdsAny() {
    return this.positions.size > 0;
  }
  /** Whether a live stream on `handle` would resume after a cancel, so cancelling it costs no snapshot. */
  canResume(handle2) {
    return this.resumable.has(handle2);
  }
  setResumable(handle2, resumable) {
    if (resumable) {
      this.resumable.add(handle2);
    } else {
      this.resumable.delete(handle2);
    }
  }
  isCatchingUp(handle2) {
    return this.catchingUp.has(handle2);
  }
  setCatchingUp(handle2, active) {
    if (active === this.catchingUp.has(handle2)) {
      return;
    }
    if (active) {
      this.catchingUp.add(handle2);
    } else {
      this.catchingUp.delete(handle2);
    }
    this.notify();
  }
  // For useSyncExternalStore, so only the header re-renders when a catch-up starts or ends.
  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  anyCatchingUp = () => this.catchingUp.size > 0;
  notify() {
    for (const listener of this.listeners) {
      listener();
    }
  }
};
function createTerminalStreamResumeCursor(state, handle2, canResume) {
  const resume2 = canResume ? state.take(handle2) : null;
  let streamToken = null;
  let streamId2;
  let applying = false;
  let units = 0;
  const setToken = (token) => {
    streamToken = token;
    state.setResumable(handle2, token !== null);
  };
  state.setCatchingUp(handle2, resume2 !== null);
  return {
    params: resume2 ? { resume: resume2 } : {},
    /** True when the host resumed: the xterm already shows everything before the output that follows. */
    subscribed(reply) {
      setToken(
        reply.outputAck === true && typeof reply.streamToken === "string" ? reply.streamToken : null
      );
      streamId2 = reply.streamId;
      units = 0;
      applying = resume2 !== null && reply.resumed === true;
      if (applying) {
        state.setCatchingUp(handle2, false);
      }
      return applying;
    },
    snapshotApplied(snapshotStreamId) {
      if (snapshotStreamId === streamId2) {
        applying = true;
        units = 0;
      }
      state.setCatchingUp(handle2, false);
    },
    output(event2, written) {
      if (!applying) {
        return;
      }
      if (!written || event2.streamId !== streamId2 || typeof event2.chunk !== "string") {
        setToken(null);
        return;
      }
      units += event2.chunk.length;
    },
    /** A mid-stream snapshot redraws the xterm, and the host stops recording this stream for resume. */
    invalidate() {
      setToken(null);
    },
    ended(type) {
      if (type === "error") {
        setToken(null);
      }
    },
    /** Keeps the position for the next subscribe when the xterm still shows this stream's output. */
    stop(stillShown) {
      state.setCatchingUp(handle2, false);
      if (applying && streamToken !== null && stillShown) {
        state.save(handle2, { streamToken, units });
      }
      setToken(null);
    }
  };
}

// mobile/src/terminal/session/streaming/terminal-stream-layout.ts
function acceptTerminalLayoutSeq(marks2, handle2, data) {
  const eventSeq = typeof data.seq === "number" ? data.seq : null;
  if (eventSeq != null && data.type === "resized") {
    const last = marks2.get(handle2);
    if (last != null && eventSeq < last && last - eventSeq <= 20) {
      console.log("[fit][session] DROP-stale-seq", {
        handle: handle2.slice(-8),
        type: data.type,
        eventSeq,
        lastSeq: last,
        cols: data.cols,
        rows: data.rows,
        displayMode: data.displayMode
      });
      return false;
    }
    marks2.set(handle2, eventSeq);
  } else if (data.type === "subscribed" && eventSeq != null) {
    marks2.set(handle2, eventSeq);
  } else if (data.type === "subscribed") {
    marks2.delete(handle2);
  }
  return true;
}

// src/shared/remote-runtime/pairing/paired-runtime-connection.ts
function pairedRuntimeConnectionFromOffer(offer) {
  return {
    endpoint: offer.endpoint,
    hostPublicKeyB64: offer.publicKeyB64,
    credential: { kind: "token", deviceToken: offer.deviceToken },
    ...offer.pairedDeviceId ? { pairedDeviceId: offer.pairedDeviceId } : {}
  };
}
function pairedRuntimeTokenCredential(connection) {
  return connection.credential.kind === "token" ? connection.credential : { kind: "token", deviceToken: "" };
}

// src/shared/remote-runtime/pairing/mobile-pairing-protocol-limits.ts
var PAIRING_CODE_MAX_CHARACTERS = 128 * 1024;
var PAIRING_INPUT_MAX_CHARACTERS = PAIRING_CODE_MAX_CHARACTERS + 1024;
var PAIRING_ENDPOINT_MAX_CHARACTERS = 16 * 1024;
var PAIRING_DEVICE_TOKEN_MAX_CHARACTERS = 64 * 1024;
var PAIRING_PUBLIC_KEY_MAX_CHARACTERS = 4 * 1024;
var PAIRING_RELAY_URL_MAX_CHARACTERS = 2048;

// src/shared/remote-runtime/host-status/runtime-host-descriptor.ts
var RuntimeHostDescriptorSchema = object({
  installationId: string2().regex(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/),
  machineBinding: string2().regex(/^[A-Za-z0-9_-]{43}$/).optional()
});

// src/shared/remote-runtime/pairing/mobile-relay-pairing-offer.ts
var PAIRING_OFFER_VERSION = 2;
var PairingScopeSchema = lazyZodSchema(() => _enum(["mobile", "runtime"]));
var BASE64URL_16_PATTERN = /^[A-Za-z0-9_-]{16}$/;
var BASE64URL_43_PATTERN = /^[A-Za-z0-9_-]{43}$/;
var MAX_INVITE_TTL_MS = 10 * 60 * 1e3;
var INVITE_EXPIRY_CLOCK_SKEW_MS = 30 * 1e3;
function isPairingInviteFresh(inviteExpiresAt, now2) {
  return inviteExpiresAt > now2 && inviteExpiresAt <= now2 + MAX_INVITE_TTL_MS + INVITE_EXPIRY_CLOCK_SKEW_MS;
}
function isCanonicalHttpsOrigin(value) {
  if (value.length > PAIRING_RELAY_URL_MAX_CHARACTERS || new TextEncoder().encode(value).length > PAIRING_RELAY_URL_MAX_CHARACTERS) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && value === parsed.origin;
  } catch {
    return false;
  }
}
function isCanonicalBase64Key(value) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    return false;
  }
  try {
    const decoded = atob(value);
    return decoded.length === 32 && btoa(decoded) === value;
  } catch {
    return false;
  }
}
var PAIRING_RELAY_OFFER_FIELDS = {
  v: lazyZodSchema(() => literal(1)),
  directorUrl: lazyZodSchema(
    () => string2().min(1).refine(isCanonicalHttpsOrigin, "Expected canonical HTTPS origin")
  ),
  cellUrl: lazyZodSchema(
    () => string2().min(1).refine(isCanonicalHttpsOrigin, "Expected canonical HTTPS origin")
  ),
  assignmentEpoch: lazyZodSchema(() => number2().int().min(0).max(Number.MAX_SAFE_INTEGER)),
  relayHostId: lazyZodSchema(() => string2().regex(BASE64URL_16_PATTERN)),
  inviteToken: lazyZodSchema(() => string2().regex(BASE64URL_43_PATTERN)),
  e2eeFraming: lazyZodSchema(() => literal(2))
};
function createPairingOfferSchema(now2 = () => Date.now()) {
  const relaySchema = object({
    ...PAIRING_RELAY_OFFER_FIELDS,
    inviteExpiresAt: number2().int().refine(
      (value) => isPairingInviteFresh(value, now2()),
      "Expected a future invite expiry no more than 10 minutes away"
    )
  });
  return object({
    v: literal(PAIRING_OFFER_VERSION),
    endpoint: string2().min(1).max(PAIRING_ENDPOINT_MAX_CHARACTERS),
    deviceToken: string2().min(1).max(PAIRING_DEVICE_TOKEN_MAX_CHARACTERS),
    // Pairing pins the Curve25519 key; verify relayHostId from its decoded bytes later.
    publicKeyB64: string2().min(1).max(PAIRING_PUBLIC_KEY_MAX_CHARACTERS),
    pairedDeviceId: string2().min(1).max(128).optional(),
    scope: PairingScopeSchema.optional(),
    relay: relaySchema.optional(),
    // Why catch: a descriptor this build cannot read is dropped, never a reason to refuse pairing.
    hostDescriptor: RuntimeHostDescriptorSchema.optional().catch(void 0)
  }).superRefine((offer, ctx) => {
    if (offer.relay && offer.scope === "runtime") {
      ctx.addIssue({
        code: "custom",
        path: ["relay"],
        message: "Relay is invalid for runtime scope"
      });
    }
    if (offer.relay && !isCanonicalBase64Key(offer.publicKeyB64)) {
      ctx.addIssue({
        code: "custom",
        path: ["publicKeyB64"],
        message: "Relay offers require a canonical 32-byte public key"
      });
    }
  });
}
var PairingOfferSchema = lazyZodSchema(() => createPairingOfferSchema());

// src/shared/remote-runtime/pairing/mobile-pairing-base64.ts
function normalizePairingBase64(base64url2) {
  if (base64url2.length === 0 || base64url2.length > PAIRING_CODE_MAX_CHARACTERS || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(base64url2)) {
    throw new Error("Invalid pairing code");
  }
  const base642 = base64url2.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (base642.length % 4 === 1) {
    throw new Error("Invalid pairing code");
  }
  return base642.padEnd(Math.ceil(base642.length / 4) * 4, "=");
}

// src/shared/validation/plain-record.ts
function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// src/shared/remote-runtime/pairing/pairing.ts
function decodePairingOffer(url) {
  if (url.length > PAIRING_INPUT_MAX_CHARACTERS) {
    throw new Error("Invalid pairing URL: pairing code exceeds safe size");
  }
  const code = extractPairingCodeFromUrl(url);
  if (!code) {
    throw new Error("Invalid pairing URL: must start with orca://pair and include a pairing code");
  }
  return decodePairingBase64(code);
}
function extractPairingCodeFromUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "orca:" || parsed.hostname !== "pair") {
    return null;
  }
  if (parsed.pathname !== "" && parsed.pathname !== "/") {
    return null;
  }
  const code = parsed.searchParams.get("code");
  if (code) {
    return code;
  }
  return parsed.hash ? parsed.hash.slice(1) || null : null;
}
function decodeBase64ToUtf8(base642) {
  return typeof Buffer === "undefined" ? new TextDecoder().decode(
    Uint8Array.from(atob(base642), (character) => character.charCodeAt(0))
  ) : Buffer.from(base642, "base64").toString("utf-8");
}
function decodePairingBase64(base64url2) {
  const base642 = normalizePairingBase64(base64url2);
  return PairingOfferSchema.parse(JSON.parse(decodeBase64ToUtf8(base642)));
}

// ../../../../../.local/share/pnpm/store/v11/links/@/ws/8.23.2/dfcd7303ff83d1366c1b059d7eddf850b55b1ae96ae7bdcd06b7d4324fd3c741/node_modules/ws/wrapper.mjs
var import_stream = __toESM(require_stream(), 1);
var import_extension = __toESM(require_extension(), 1);
var import_permessage_deflate = __toESM(require_permessage_deflate(), 1);
var import_receiver = __toESM(require_receiver(), 1);
var import_sender = __toESM(require_sender(), 1);
var import_subprotocol = __toESM(require_subprotocol(), 1);
var import_websocket = __toESM(require_websocket(), 1);
var import_websocket_server = __toESM(require_websocket_server(), 1);
var wrapper_default = import_websocket.default;

// src/shared/remote-runtime/remote-runtime-client-handshake.ts
async function sendRemoteRuntimeTokenAuth(args) {
  let frame;
  try {
    frame = await args.handshake.sealAuth(args.credential, {
      clientCapabilities: args.clientCapabilities
    });
  } catch (error2) {
    args.fail(error2);
    return;
  }
  if (args.stillAwaiting()) {
    args.send(frame);
  }
}
function formatRemoteRuntimeCloseMessage(code, reason) {
  const suffixParts = [];
  if (code !== 1005 && code !== 1006) {
    suffixParts.push(String(code));
  }
  const reasonText = reason.toString().trim();
  if (reasonText) {
    suffixParts.push(reasonText);
  }
  return suffixParts.length > 0 ? `Remote Orca runtime closed the connection (${suffixParts.join(": ")}).` : "Remote Orca runtime closed the connection.";
}

// src/shared/remote-runtime/pairing/device-key-proof.ts
var import_tweetnacl = __toESM(require_nacl_fast());
var DOMAIN = "orca-device-proof/v1";
var TRANSCRIPT_HASH_BYTES = 32;
function encodeDeviceProofMessage(purpose, transcriptHash) {
  if (transcriptHash.length !== TRANSCRIPT_HASH_BYTES) {
    throw new Error("device proof needs a 32-byte transcript hash");
  }
  const prefix = new TextEncoder().encode(`${DOMAIN}\0${purpose}\0`);
  const message = new Uint8Array(prefix.length + transcriptHash.length);
  message.set(prefix);
  message.set(transcriptHash, prefix.length);
  return message;
}

// src/shared/remote-runtime/e2ee/e2ee-byte-arrays.ts
function concatBytes(parts) {
  const result = new Uint8Array(parts.reduce((total, part2) => total + part2.length, 0));
  let offset = 0;
  for (const part2 of parts) {
    result.set(part2, offset);
    offset += part2.length;
  }
  return result;
}
function equalBytes(left, right) {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

// src/shared/remote-runtime/e2ee/mobile-e2ee-v2-contract.ts
var MOBILE_E2EE_V2_PROTOCOL = "orca-mobile-e2ee";
var MOBILE_E2EE_V2_TRANSCRIPT_DOMAIN = "orca-mobile-e2ee/v2/transcript";
var BASE64URL_16_PATTERN2 = /^[A-Za-z0-9_-]{16}$/;
function validateMobileE2EEV2Handshake(helloValue, readyValue) {
  if (!isExactRecord(helloValue, [
    "type",
    "v",
    "clientPublicKeyB64",
    "clientNonceB64",
    "capabilities",
    "context"
  ]) || !isExactRecord(readyValue, [
    "type",
    "v",
    "desktopPublicKeyB64",
    "clientNonceB64",
    "desktopNonceB64",
    "selection",
    "context"
  ]) || helloValue.type !== "e2ee_hello" || helloValue.v !== 2 || readyValue.type !== "e2ee_ready" || readyValue.v !== 2 || !hasExactCapabilities(helloValue.capabilities) || !hasMatchingSelection(helloValue.capabilities, readyValue.selection) || readyValue.clientNonceB64 !== helloValue.clientNonceB64) {
    return null;
  }
  const helloContext = parseContext(helloValue.context);
  const readyContext = parseContext(readyValue.context);
  if (!helloContext || !readyContext || !contextsEqual(helloContext, readyContext)) {
    return null;
  }
  const clientPublicKey = decodeCanonicalBase64Bytes(helloValue.clientPublicKeyB64, 32);
  const desktopPublicKey = decodeCanonicalBase64Bytes(readyValue.desktopPublicKeyB64, 32);
  const clientNonce = decodeCanonicalBase64Bytes(helloValue.clientNonceB64, 32);
  const desktopNonce = decodeCanonicalBase64Bytes(readyValue.desktopNonceB64, 32);
  if (!clientPublicKey || !desktopPublicKey || !clientNonce || !desktopNonce) {
    return null;
  }
  return {
    hello: helloValue,
    ready: readyValue,
    clientPublicKey,
    desktopPublicKey,
    clientNonce,
    desktopNonce
  };
}
function encodeMobileE2EEV2Transcript(handshake) {
  const { hello, ready } = handshake;
  const contextFields = (prefix, ctx) => [
    [`${prefix}.context.protocol`, utf8(ctx.protocol)],
    [`${prefix}.context.initiator`, utf8(ctx.initiator)],
    [`${prefix}.context.responder`, utf8(ctx.responder)],
    [`${prefix}.context.transport`, utf8(ctx.transport)],
    [`${prefix}.context.relay-host-id`, utf8(ctx.relayHostId ?? "")]
  ];
  const fields = [
    ["domain", utf8(MOBILE_E2EE_V2_TRANSCRIPT_DOMAIN)],
    ["mobile-to-desktop.type", utf8(hello.type)],
    ["mobile-to-desktop.version", uint32(hello.v)],
    ["mobile-to-desktop.client-public-key", handshake.clientPublicKey],
    ["mobile-to-desktop.client-nonce", handshake.clientNonce],
    ["mobile-to-desktop.capabilities.framing", encodeNumberList(hello.capabilities.framing)],
    [
      "mobile-to-desktop.capabilities.payload-kinds",
      encodeStringList(hello.capabilities.payloadKinds)
    ]
  ];
  if (hello.capabilities.ciphers) {
    fields.push([
      "mobile-to-desktop.capabilities.ciphers",
      encodeStringList(hello.capabilities.ciphers)
    ]);
  }
  fields.push(
    ...contextFields("mobile-to-desktop", hello.context),
    ["desktop-to-mobile.type", utf8(ready.type)],
    ["desktop-to-mobile.version", uint32(ready.v)],
    ["desktop-to-mobile.desktop-public-key", handshake.desktopPublicKey],
    ["desktop-to-mobile.client-nonce-echo", handshake.clientNonce],
    ["desktop-to-mobile.desktop-nonce", handshake.desktopNonce],
    ["desktop-to-mobile.selection.framing", uint32(ready.selection.framing)],
    ["desktop-to-mobile.selection.payload-kinds", encodeStringList(ready.selection.payloadKinds)]
  );
  if (ready.selection.cipher) {
    fields.push(["desktop-to-mobile.selection.cipher", utf8(ready.selection.cipher)]);
  }
  fields.push(...contextFields("desktop-to-mobile", ready.context));
  return concatBytes(
    fields.map(
      ([name, value]) => concatBytes([uint32(utf8(name).length), utf8(name), uint32(value.length), value])
    )
  );
}
function parseContext(value) {
  if (!isPlainRecord(value)) {
    return null;
  }
  const transport = value.transport;
  const keys = transport === "relay" ? ["protocol", "initiator", "responder", "transport", "relayHostId"] : ["protocol", "initiator", "responder", "transport"];
  if (!isExactRecord(value, keys)) {
    return null;
  }
  if (value.protocol !== MOBILE_E2EE_V2_PROTOCOL || value.initiator !== "mobile" || value.responder !== "desktop" || transport !== "direct" && transport !== "relay") {
    return null;
  }
  if (transport === "relay" && (typeof value.relayHostId !== "string" || !BASE64URL_16_PATTERN2.test(value.relayHostId))) {
    return null;
  }
  return value;
}
function isValidCipher(value) {
  return value === "xsalsa20-poly1305" || value === "aes-256-gcm";
}
function hasValidCiphers(value) {
  return Array.isArray(value) && value.length > 0 && value.length <= 2 && value.every(isValidCipher) && new Set(value).size === value.length;
}
function isTextBinaryPayloadKinds(value) {
  return Array.isArray(value) && value.length === 2 && value[0] === "text" && value[1] === "binary";
}
function hasExactCapabilities(value) {
  if (!isPlainRecord(value)) {
    return false;
  }
  const hasCiphers = "ciphers" in value;
  return isExactRecord(
    value,
    hasCiphers ? ["framing", "payloadKinds", "ciphers"] : ["framing", "payloadKinds"]
  ) && Array.isArray(value.framing) && value.framing.length === 1 && value.framing[0] === 2 && isTextBinaryPayloadKinds(value.payloadKinds) && (!hasCiphers || hasValidCiphers(value.ciphers));
}
function hasMatchingSelection(capabilities, value) {
  const hasCiphers = capabilities.ciphers !== void 0;
  return isExactRecord(
    value,
    hasCiphers ? ["framing", "payloadKinds", "cipher"] : ["framing", "payloadKinds"]
  ) && value.framing === 2 && isTextBinaryPayloadKinds(value.payloadKinds) && (!hasCiphers || isValidCipher(value.cipher) && capabilities.ciphers.includes(value.cipher));
}
function contextsEqual(left, right) {
  return left.protocol === right.protocol && left.initiator === right.initiator && left.responder === right.responder && left.transport === right.transport && left.relayHostId === right.relayHostId;
}
function decodeCanonicalBase64Bytes(value, length) {
  if (typeof value !== "string" || value.length !== Math.ceil(length / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return null;
  }
  try {
    const binary = atob(value);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return bytes.length === length && encodeBase64(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}
function encodeBase64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}
function encodeNumberList(values) {
  return concatBytes([uint32(values.length), ...values.map(uint32)]);
}
function encodeStringList(values) {
  return concatBytes([
    uint32(values.length),
    ...values.map((value) => {
      const bytes = utf8(value);
      return concatBytes([uint32(bytes.length), bytes]);
    })
  ]);
}
function uint32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, false);
  return bytes;
}
var TEXT_ENCODER = new TextEncoder();
var utf8 = (value) => TEXT_ENCODER.encode(value);
function isExactRecord(value, keys) {
  if (!isPlainRecord(value)) {
    return false;
  }
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

// src/shared/remote-runtime/e2ee/mobile-e2ee-v2-framing.ts
var import_tweetnacl2 = __toESM(require_nacl_fast());
var NONCE_LENGTH = 24;
var AES_GCM_IV_LENGTH = 12;
var AES_GCM_TAG_LENGTH = 16;
var SESSION_ID_LENGTH = 32;
var HEADER_LENGTH = SESSION_ID_LENGTH + 1 + 1 + 8;
var FRAME_VERSION = 2;
var MAX_COUNTER = (1n << 64n) - 1n;
function sealMobileE2EEV2Frame(args) {
  validateFrameInputs(args.key, args.sessionId, args.counter);
  if (args.cipher === "aes-256-gcm") {
    if (!args.sealAes256Gcm) {
      throw new Error("AES-256-GCM seal primitive is unavailable");
    }
    const iv = encodeAesGcmIv(args);
    const aad = encodeHeader(args);
    return args.sealAes256Gcm(args.payload, iv, args.key, aad);
  }
  const nonce = encodeNonce(args);
  const plaintext = new Uint8Array(HEADER_LENGTH + args.payload.length);
  writeHeader(plaintext, args);
  plaintext.set(args.payload, HEADER_LENGTH);
  const ciphertext = (args.sealSecretbox ?? import_tweetnacl2.default.secretbox)(plaintext, nonce, args.key);
  const out = new Uint8Array(NONCE_LENGTH + ciphertext.length);
  out.set(nonce, 0);
  out.set(ciphertext, NONCE_LENGTH);
  return out;
}
function openMobileE2EEV2Frame(args) {
  validateFrameInputs(args.key, args.sessionId, args.expectedCounter);
  const expected = {
    sessionId: args.sessionId,
    direction: args.direction,
    payloadKind: args.payloadKind,
    counter: args.expectedCounter
  };
  if (args.cipher === "aes-256-gcm") {
    if (!args.openAes256Gcm || args.frame.length < AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH) {
      return null;
    }
    const iv = encodeAesGcmIv(expected);
    if (!equalBytes(args.frame.subarray(0, AES_GCM_IV_LENGTH), iv)) {
      return null;
    }
    return args.openAes256Gcm(args.frame, iv, args.key, encodeHeader(expected));
  }
  if (args.frame.length < NONCE_LENGTH + import_tweetnacl2.default.secretbox.overheadLength + HEADER_LENGTH) {
    return null;
  }
  const nonce = encodeNonce(expected);
  if (!equalBytes(args.frame.subarray(0, NONCE_LENGTH), nonce)) {
    return null;
  }
  const openSecretbox = args.openSecretbox ?? import_tweetnacl2.default.secretbox.open;
  const plaintext = openSecretbox(args.frame.subarray(NONCE_LENGTH), nonce, args.key);
  if (!plaintext) {
    return null;
  }
  const header = encodeHeader(expected);
  if (!equalBytes(plaintext.subarray(0, HEADER_LENGTH), header)) {
    return null;
  }
  return plaintext.subarray(HEADER_LENGTH);
}
function writeHeader(target, args) {
  target.set(args.sessionId, 0);
  target[SESSION_ID_LENGTH] = directionByte(args.direction);
  target[SESSION_ID_LENGTH + 1] = payloadKindByte(args.payloadKind);
  writeUint64(target, SESSION_ID_LENGTH + 2, args.counter);
}
function encodeHeader(args) {
  const header = new Uint8Array(HEADER_LENGTH);
  writeHeader(header, args);
  return header;
}
function encodeNonce(args) {
  const nonce = new Uint8Array(NONCE_LENGTH);
  nonce.set(args.sessionId.subarray(0, 12), 0);
  nonce[12] = FRAME_VERSION;
  nonce[13] = directionByte(args.direction);
  nonce[14] = payloadKindByte(args.payloadKind);
  nonce[15] = 0;
  writeUint64(nonce, 16, args.counter);
  return nonce;
}
function encodeAesGcmIv(args) {
  const iv = new Uint8Array(AES_GCM_IV_LENGTH);
  iv[0] = args.sessionId[0];
  iv[1] = args.sessionId[1];
  iv[2] = FRAME_VERSION;
  iv[3] = directionByte(args.direction) << 1 | payloadKindByte(args.payloadKind);
  writeUint64(iv, 4, args.counter);
  return iv;
}
function directionByte(direction) {
  return direction === "mobile-to-desktop" ? 0 : 1;
}
function payloadKindByte(kind) {
  return kind === "text" ? 0 : 1;
}
function validateFrameInputs(key, sessionId, counter) {
  if (key.length !== import_tweetnacl2.default.secretbox.keyLength) {
    throw new Error(`Invalid E2EE v2 key length: ${key.length}`);
  }
  if (sessionId.length !== SESSION_ID_LENGTH) {
    throw new Error(`Invalid E2EE v2 session ID length: ${sessionId.length}`);
  }
  if (counter < 0n || counter > MAX_COUNTER) {
    throw new Error(`Invalid E2EE v2 counter: ${counter}`);
  }
}
function writeUint64(target, offset, value) {
  let remaining = value;
  for (let index = 7; index >= 0; index--) {
    target[offset + index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
}

// src/shared/remote-runtime/e2ee/paired-e2ee-v2-client-session.ts
var TEXT_ENCODER2 = new TextEncoder();
var TEXT_DECODER = new TextDecoder();
var PairedE2EEV2ClientSession = class _PairedE2EEV2ClientSession {
  constructor(primitives, clientSecretKey, pinnedDesktopPublicKey, hello) {
    this.primitives = primitives;
    this.clientSecretKey = clientSecretKey;
    this.pinnedDesktopPublicKey = pinnedDesktopPublicKey;
    this.hello = hello;
  }
  primitives;
  clientSecretKey;
  pinnedDesktopPublicKey;
  hello;
  inboundCounter = 0n;
  outboundCounter = 0n;
  schedule = null;
  precomputedSharedSecret = null;
  cipher = "xsalsa20-poly1305";
  transcriptHashB64Value = null;
  static create(args) {
    const { primitives } = args;
    const keyPair = args.clientKeyPair ?? primitives.generateKeyPair();
    const clientNonce = args.clientNonce ?? primitives.randomBytes(32);
    if (clientNonce.length !== 32) {
      throw new Error(`Invalid client nonce length: ${clientNonce.length}`);
    }
    const offeredCiphers = args.ciphers && args.ciphers.length > 0 ? args.ciphers.filter(
      (cipher) => cipher !== "aes-256-gcm" || primitives.sealAes256Gcm !== void 0 && primitives.openAes256Gcm !== void 0
    ) : void 0;
    return new _PairedE2EEV2ClientSession(
      primitives,
      keyPair.secretKey,
      primitives.publicKeyFromBase64(args.desktopPublicKeyB64),
      {
        type: "e2ee_hello",
        v: 2,
        clientPublicKeyB64: primitives.publicKeyToBase64(keyPair.publicKey),
        clientNonceB64: primitives.encodeBase64(clientNonce),
        capabilities: {
          framing: [2],
          payloadKinds: ["text", "binary"],
          ...offeredCiphers && offeredCiphers.length > 0 ? { ciphers: offeredCiphers } : {}
        },
        context: {
          protocol: "orca-mobile-e2ee",
          initiator: "mobile",
          responder: "desktop",
          transport: args.transport,
          ...args.relayHostId ? { relayHostId: args.relayHostId } : {}
        }
      }
    );
  }
  // Precompute Curve25519 DH during the idle TCP/TLS/relay wait so acceptReady() only runs HKDF.
  precomputeSharedSecret() {
    this.precomputedSharedSecret ??= this.primitives.deriveSharedKey(
      this.clientSecretKey,
      this.pinnedDesktopPublicKey
    );
  }
  classifyReady(ready) {
    const handshake = validateMobileE2EEV2Handshake(this.hello, ready);
    if (!handshake) {
      return "unexpected";
    }
    if (!equalBytes(handshake.desktopPublicKey, this.pinnedDesktopPublicKey)) {
      return "host_key_mismatch";
    }
    const selectedCipher = handshake.ready.selection.cipher ?? "xsalsa20-poly1305";
    if (selectedCipher === "aes-256-gcm" && (!this.primitives.sealAes256Gcm || !this.primitives.openAes256Gcm)) {
      return "unexpected";
    }
    this.cipher = selectedCipher;
    const sharedSecret = this.precomputedSharedSecret ?? this.primitives.deriveSharedKey(this.clientSecretKey, this.pinnedDesktopPublicKey);
    this.precomputedSharedSecret = null;
    this.schedule = this.primitives.deriveV2KeySchedule({
      sharedSecret,
      transcript: encodeMobileE2EEV2Transcript(handshake),
      clientNonce: handshake.clientNonce,
      desktopNonce: handshake.desktopNonce
    });
    this.transcriptHashB64Value = this.primitives.encodeBase64(this.schedule.transcriptHash);
    return "accepted";
  }
  acceptReady(ready) {
    return this.classifyReady(ready) === "accepted";
  }
  get isReady() {
    return this.transcriptHashB64Value !== null;
  }
  get transcriptHashB64() {
    if (!this.transcriptHashB64Value) {
      throw new Error("E2EE v2 ready has not been accepted");
    }
    return this.transcriptHashB64Value;
  }
  openText(frameB64) {
    const frame = this.decodeCanonicalBase64(frameB64);
    if (!frame) {
      return null;
    }
    const plaintext = this.open(frame, "text");
    if (!plaintext) {
      return null;
    }
    return this.primitives.decodeUtf8 ? this.primitives.decodeUtf8(plaintext) : TEXT_DECODER.decode(plaintext);
  }
  openBinary(frame) {
    return this.open(frame, "binary");
  }
  sealText(plaintext) {
    return this.primitives.encodeBase64(this.seal(TEXT_ENCODER2.encode(plaintext), "text"));
  }
  sealBinary(plaintext) {
    return this.seal(plaintext, "binary");
  }
  open(frame, payloadKind) {
    if (!this.schedule) {
      return null;
    }
    const plaintext = openMobileE2EEV2Frame({
      frame,
      key: this.schedule.desktopToMobileKey,
      sessionId: this.schedule.sessionId,
      direction: "desktop-to-mobile",
      payloadKind,
      expectedCounter: this.inboundCounter,
      cipher: this.cipher,
      openSecretbox: this.primitives.openSecretbox,
      openAes256Gcm: this.primitives.openAes256Gcm
    });
    if (plaintext) {
      this.inboundCounter++;
    }
    return plaintext;
  }
  seal(plaintext, payloadKind) {
    if (!this.schedule) {
      throw new Error("E2EE v2 ready has not been accepted");
    }
    const frame = sealMobileE2EEV2Frame({
      payload: plaintext,
      key: this.schedule.mobileToDesktopKey,
      sessionId: this.schedule.sessionId,
      direction: "mobile-to-desktop",
      payloadKind,
      counter: this.outboundCounter,
      cipher: this.cipher,
      sealSecretbox: this.primitives.sealSecretbox,
      sealAes256Gcm: this.primitives.sealAes256Gcm
    });
    this.outboundCounter++;
    return frame;
  }
  decodeCanonicalBase64(value) {
    if (this.primitives.decodeCanonicalBase64) {
      return this.primitives.decodeCanonicalBase64(value);
    }
    try {
      const bytes = this.primitives.decodeBase64(value);
      return this.primitives.encodeBase64(bytes) === value ? bytes : null;
    } catch {
      return null;
    }
  }
};

// src/shared/validation/record.ts
function isRecord(value) {
  return typeof value === "object" && value !== null;
}

// src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake.ts
var PAIRED_E2EE_HOST_KEY_MISMATCH_MESSAGE = "Remote Orca runtime identity does not match the pinned host key. If the server was reinitialized or replaced, generate a new pairing code on the server and re-pair this client.";
var PairedE2EEDowngradeError = class extends Error {
  constructor(stage) {
    super(`host is latched to E2EE v2; refusing legacy ${stage}`);
  }
};
function createPairedE2EEClientHandshake(args) {
  return args.framing === "v2" ? createV2Handshake(args) : createLegacyHandshake(args);
}
function createLegacyHandshake(args) {
  const { primitives } = args;
  const parseJson = args.parseJson ?? JSON.parse;
  const serializeJson = args.serializeJson ?? JSON.stringify;
  const mayUseLegacy = () => args.legacyGate?.mayUseLegacy() ?? true;
  const keyPair = args.clientKeyPair ?? primitives.generateKeyPair();
  const channel = createPairedE2EELegacyChannel(
    primitives,
    primitives.deriveSharedKey(
      keyPair.secretKey,
      primitives.publicKeyFromBase64(args.hostPublicKeyB64)
    )
  );
  return {
    framing: "legacy",
    channel,
    helloText: () => {
      if (!mayUseLegacy()) {
        throw new PairedE2EEDowngradeError("hello");
      }
      return JSON.stringify({
        type: "e2ee_hello",
        publicKeyB64: primitives.publicKeyToBase64(keyPair.publicKey)
      });
    },
    acceptReadyText: (frame) => {
      const ready = parseJsonOrUndefined(frame, parseJson);
      if (ready === void 0) {
        return "invalid";
      }
      if (readStringField(ready, "type") !== "e2ee_ready") {
        return "unexpected";
      }
      return mayUseLegacy() ? "accepted" : "downgrade_refused";
    },
    transcriptHashB64: () => null,
    sealAuth: async (credential, options) => {
      if (credential.kind !== "token" || credential.teammateView) {
        throw new Error("device-key credentials need E2EE v2");
      }
      if (!mayUseLegacy()) {
        throw new PairedE2EEDowngradeError("auth");
      }
      return channel.sealText(
        serializeJson({
          type: "e2ee_auth",
          deviceToken: credential.deviceToken,
          ...options?.clientCapabilities ? { clientCapabilities: options.clientCapabilities } : {}
        })
      );
    },
    classifyAuthReply: (plaintext) => {
      const reply = parseJsonOrUndefined(plaintext, parseJson);
      if (reply === void 0) {
        return { kind: "invalid" };
      }
      const type = readStringField(reply, "type");
      return type === "e2ee_authenticated" ? { kind: "authenticated" } : rejectedReply(reply);
    }
  };
}
function createPairedE2EELegacyChannel(primitives, sharedKey) {
  return {
    sealText: (plaintext) => primitives.sealLegacyText(plaintext, sharedKey),
    openText: (frame) => primitives.openLegacyText(frame, sharedKey),
    sealBinary: (plaintext) => primitives.sealLegacyBinary(plaintext, sharedKey),
    openBinary: (frame) => primitives.openLegacyBinary(frame, sharedKey)
  };
}
function createV2Handshake(args) {
  const parseJson = args.parseJson ?? JSON.parse;
  const serializeJson = args.serializeJson ?? JSON.stringify;
  if (!args.transport) {
    throw new Error("E2EE v2 handshake requires a transport context");
  }
  const session = PairedE2EEV2ClientSession.create({
    primitives: args.primitives,
    desktopPublicKeyB64: args.hostPublicKeyB64,
    transport: args.transport,
    relayHostId: args.relayHostId,
    ciphers: args.ciphers,
    clientKeyPair: args.clientKeyPair,
    clientNonce: args.clientNonce
  });
  const sealTokenAuth = (credential, options) => {
    const transcriptHashB64 = session.transcriptHashB64;
    const capabilities = args.v2TokenCapabilities ? options?.clientCapabilities : void 0;
    return session.sealText(
      serializeJson({
        ...pairedE2EEV2TokenAuth(transcriptHashB64, credential.deviceToken),
        ...capabilities && { clientCapabilities: capabilities },
        ...credential.teammateView && { teammateView: credential.teammateView }
      })
    );
  };
  const sealDeviceKeyAuth = (credential, deviceProofB64, options) => session.sealText(
    serializeJson({
      ...pairedE2EEV2DeviceKeyAuth(
        session.transcriptHashB64,
        credential.deviceId,
        deviceProofB64
      ),
      ...options?.clientCapabilities && { clientCapabilities: options.clientCapabilities },
      ...credential.teammateView && { teammateView: credential.teammateView }
    })
  );
  const sealSyncAuth = (credential, options) => credential.kind === "token" ? sealTokenAuth(credential, options) : "signProof" in credential ? sealDeviceKeyAuth(credential, credential.signProof(session.transcriptHashB64), options) : null;
  return {
    framing: "v2",
    channel: session,
    helloText: () => JSON.stringify(session.hello),
    precomputeSharedSecret: () => session.precomputeSharedSecret(),
    acceptReadyText: (frame) => {
      const ready = parseJsonOrUndefined(frame, parseJson);
      return ready === void 0 ? "invalid" : session.classifyReady(ready);
    },
    transcriptHashB64: () => session.isReady ? session.transcriptHashB64 : null,
    sealAuthSync: sealSyncAuth,
    sealAuth: async (credential, options) => {
      const syncFrame = sealSyncAuth(credential, options);
      if (syncFrame !== null) {
        return syncFrame;
      }
      if (credential.kind !== "device-key" || !("sign" in credential)) {
        throw new Error("Unsupported E2EE v2 credential");
      }
      const sig = await credential.sign(
        encodeDeviceProofMessage("auth", args.primitives.decodeBase64(session.transcriptHashB64))
      );
      return sealDeviceKeyAuth(credential, args.primitives.encodeBase64(sig), options);
    },
    classifyAuthReply: (plaintext) => {
      const reply = parseJsonOrUndefined(plaintext, parseJson);
      return reply === void 0 ? { kind: "invalid" } : classifyPairedE2EEV2AuthReply(reply, session.transcriptHashB64);
    }
  };
}
function pairedE2EEV2TokenAuth(transcriptHashB64, deviceToken) {
  return { type: "e2ee_auth", v: 2, transcriptHashB64, deviceToken };
}
function pairedE2EEV2DeviceKeyAuth(transcriptHashB64, deviceId, deviceProofB64) {
  return { type: "e2ee_auth", v: 2, transcriptHashB64, deviceId, deviceProofB64 };
}
function classifyPairedE2EEV2AuthReply(reply, transcriptHashB64) {
  const authenticated = isRecord(reply) && Object.keys(reply).sort().join(",") === "transcriptHashB64,type,v" && reply.type === "e2ee_authenticated" && reply.v === 2 && reply.transcriptHashB64 === transcriptHashB64;
  return authenticated ? { kind: "authenticated" } : rejectedReply(reply);
}
function parseJsonOrUndefined(text2, parseJson) {
  try {
    return parseJson(text2);
  } catch {
    return void 0;
  }
}
function readStringField(value, field) {
  return isRecord(value) && typeof value[field] === "string" ? value[field] : null;
}
function rejectedReply(reply) {
  const error2 = isRecord(reply) ? reply.error : void 0;
  const errorDeviceId = readStringField(error2, "deviceId");
  return {
    kind: "rejected",
    type: readStringField(reply, "type"),
    errorCode: readStringField(error2, "code"),
    ...errorDeviceId ? { errorDeviceId } : {}
  };
}

// src/shared/remote-runtime/e2ee/paired-e2ee-framing-policy.ts
function createPairedE2EEFramingPolicy(hostPublicKeyB64, store) {
  void store.hydrate();
  let helloRefused = false;
  const mayUseLegacy = () => store.isLatched(hostPublicKeyB64) === false;
  return {
    // Legacy fallback is allowed only for never-v2 hosts refusing direct v2; otherwise it is a downgrade.
    framingForNextDial: () => helloRefused && mayUseLegacy() ? "legacy" : "v2",
    mayUseLegacy,
    helloRefusalIsAuthFailure: () => store.isLatched(hostPublicKeyB64) === true,
    noteV2Authenticated: () => {
      helloRefused = false;
      store.latch(hostPublicKeyB64);
    },
    noteV2HelloRefused: () => {
      helloRefused = true;
      void store.hydrate();
    }
  };
}

// src/shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives.ts
var import_node_crypto2 = require("node:crypto");
var import_tweetnacl4 = __toESM(require_nacl_fast());

// src/shared/remote-runtime/e2ee/node/e2ee-crypto.ts
var import_tweetnacl3 = __toESM(require_nacl_fast());
var MAX_E2EE_TEXT_PLAINTEXT_BYTES = 4 * 1024 * 1024;
var LEGACY_E2EE_FRAME_OVERHEAD_BYTES = import_tweetnacl3.default.box.nonceLength + import_tweetnacl3.default.box.overheadLength;
var MAX_E2EE_ENCRYPTED_BASE64_CHARACTERS = Math.ceil((MAX_E2EE_TEXT_PLAINTEXT_BYTES + LEGACY_E2EE_FRAME_OVERHEAD_BYTES) / 3) * 4;
function generateKeyPair() {
  return import_tweetnacl3.default.box.keyPair();
}
function deriveSharedKey(ourSecretKey, peerPublicKey) {
  return import_tweetnacl3.default.box.before(peerPublicKey, ourSecretKey);
}
function publicKeyFromBase64(b64) {
  if (b64.length > 44) {
    throw new Error("Invalid public key: encoded value is too large");
  }
  const key = Uint8Array.from(Buffer.from(b64, "base64"));
  if (key.length !== 32) {
    throw new Error(`Invalid public key: expected 32 bytes, got ${key.length}`);
  }
  return key;
}
function publicKeyToBase64(key) {
  return Buffer.from(key.buffer, key.byteOffset, key.byteLength).toString("base64");
}
function encrypt(plaintext, sharedKey) {
  const messageBytes = new TextEncoder().encode(plaintext);
  const encrypted = encryptBytes(messageBytes, sharedKey);
  return Buffer.from(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength).toString(
    "base64"
  );
}
function decrypt(encrypted, sharedKey) {
  if (encrypted.length > MAX_E2EE_ENCRYPTED_BASE64_CHARACTERS) {
    return null;
  }
  const raw = Buffer.from(encrypted, "base64");
  const bundle = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const plaintext = decryptBytes(bundle, sharedKey);
  return plaintext ? new TextDecoder().decode(plaintext) : null;
}
function encryptBytes(plaintext, sharedKey) {
  const nonce = import_tweetnacl3.default.randomBytes(import_tweetnacl3.default.box.nonceLength);
  const ciphertext = import_tweetnacl3.default.box.after(plaintext, nonce, sharedKey);
  const bundle = new Uint8Array(nonce.length + ciphertext.length);
  bundle.set(nonce);
  bundle.set(ciphertext, nonce.length);
  return bundle;
}
function decryptBytes(bundle, sharedKey) {
  if (bundle.length < import_tweetnacl3.default.box.nonceLength + import_tweetnacl3.default.box.overheadLength) {
    return null;
  }
  const nonce = bundle.subarray(0, import_tweetnacl3.default.box.nonceLength);
  const ciphertext = bundle.subarray(import_tweetnacl3.default.box.nonceLength);
  const plaintext = import_tweetnacl3.default.box.open.after(ciphertext, nonce, sharedKey);
  if (!plaintext) {
    return null;
  }
  return plaintext;
}

// src/shared/remote-runtime/e2ee/node/mobile-e2ee-v2-node-key-schedule.ts
var import_node_crypto = require("node:crypto");
var SALT_LABEL = new TextEncoder().encode("orca-mobile-e2ee/v2/salt\0");
var INFO_LABEL = new TextEncoder().encode("orca-mobile-e2ee/v2/session\0");
function deriveMobileE2EEV2KeySchedule(args) {
  requireLength(args.sharedSecret, 32, "shared secret");
  requireLength(args.clientNonce, 32, "client nonce");
  requireLength(args.desktopNonce, 32, "desktop nonce");
  const transcriptHash = sha256(args.transcript);
  const salt = sha256(concatBytes([SALT_LABEL, args.clientNonce, args.desktopNonce]));
  const info = concatBytes([INFO_LABEL, transcriptHash]);
  const expanded = new Uint8Array((0, import_node_crypto.hkdfSync)("sha256", args.sharedSecret, salt, info, 96));
  return {
    mobileToDesktopKey: expanded.slice(0, 32),
    desktopToMobileKey: expanded.slice(32, 64),
    sessionId: expanded.slice(64, 96),
    transcriptHash
  };
}
function sha256(bytes) {
  return new Uint8Array((0, import_node_crypto.createHash)("sha256").update(bytes).digest());
}
function requireLength(bytes, expected, label) {
  if (bytes.length !== expected) {
    throw new Error(`Invalid ${label}: expected ${expected} bytes, got ${bytes.length}`);
  }
}

// src/shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives.ts
var TEXT_DECODER2 = new TextDecoder();
var BASE64_DECODE_TABLE = new Int8Array(128).fill(-1);
{
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let index = 0; index < alphabet.length; index++) {
    BASE64_DECODE_TABLE[alphabet.charCodeAt(index)] = index;
  }
}
function decodeNodeCanonicalBase64(value, maxEncodedCharacters) {
  const len = value.length;
  if (maxEncodedCharacters !== void 0 && len > maxEncodedCharacters || (len & 3) !== 0) {
    return null;
  }
  if (len === 0) {
    return new Uint8Array(0);
  }
  const padding = value.charCodeAt(len - 1) === 61 ? value.charCodeAt(len - 2) === 61 ? 2 : 1 : 0;
  const dataLen = len - padding;
  for (let index = 0; index < dataLen; index++) {
    const code = value.charCodeAt(index);
    if (code >= 128 || BASE64_DECODE_TABLE[code] < 0) {
      return null;
    }
  }
  if (padding > 0) {
    const lastSextet = BASE64_DECODE_TABLE[value.charCodeAt(dataLen - 1)];
    if ((lastSextet & (padding === 2 ? 15 : 3)) !== 0) {
      return null;
    }
  }
  const bytes = Buffer.from(value, "base64");
  return bytes.byteLength === (len >> 2) * 3 - padding ? bytes : null;
}
var AES_GCM_IV_LENGTH2 = 12;
var AES_GCM_TAG_LENGTH2 = 16;
function sealNodeAes256Gcm(plaintext, iv, key, aad) {
  const cipher = (0, import_node_crypto2.createCipheriv)("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ciphertext = cipher.update(plaintext);
  cipher.final();
  const tag = cipher.getAuthTag();
  const out = new Uint8Array(AES_GCM_IV_LENGTH2 + AES_GCM_TAG_LENGTH2 + ciphertext.byteLength);
  out.set(iv, 0);
  out.set(tag, AES_GCM_IV_LENGTH2);
  out.set(ciphertext, AES_GCM_IV_LENGTH2 + AES_GCM_TAG_LENGTH2);
  return out;
}
function openNodeAes256Gcm(frame, iv, key, aad) {
  try {
    const decipher = (0, import_node_crypto2.createDecipheriv)("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(frame.subarray(AES_GCM_IV_LENGTH2, AES_GCM_IV_LENGTH2 + AES_GCM_TAG_LENGTH2));
    const plaintext = decipher.update(frame.subarray(AES_GCM_IV_LENGTH2 + AES_GCM_TAG_LENGTH2));
    decipher.final();
    return new Uint8Array(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength);
  } catch {
    return null;
  }
}
var NODE_PAIRED_E2EE_PRIMITIVES = {
  generateKeyPair,
  deriveSharedKey,
  randomBytes: (length) => import_tweetnacl4.default.randomBytes(length),
  encodeBase64: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
  decodeBase64: (value) => {
    const buf = Buffer.from(value, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  },
  decodeCanonicalBase64: decodeNodeCanonicalBase64,
  decodeUtf8: (bytes) => TEXT_DECODER2.decode(bytes),
  publicKeyFromBase64,
  publicKeyToBase64,
  sealLegacyText: encrypt,
  openLegacyText: decrypt,
  sealLegacyBinary: encryptBytes,
  openLegacyBinary: decryptBytes,
  sealAes256Gcm: sealNodeAes256Gcm,
  openAes256Gcm: openNodeAes256Gcm,
  deriveV2KeySchedule: deriveMobileE2EEV2KeySchedule
};

// src/shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch.ts
var import_node_fs7 = require("node:fs");

// src/shared/file-content/node-bounded-file-reader.ts
var import_node_fs = require("node:fs");

// src/shared/text/format-bytes.ts
function formatFileSize(bytes, rounding) {
  const kilobytes = rounding === "down" ? Math.floor(bytes / 1024) : Math.ceil(bytes / 1024);
  return kilobytes < 1024 ? `${kilobytes} KB` : formatMegabytesOrLarger(bytes, rounding);
}
function formatMegabytesOrLarger(bytes, rounding) {
  const megabytes = toTenths(bytes, 1024 ** 2, rounding);
  if (Number(megabytes) < 1024) {
    return `${megabytes} MB`;
  }
  const gigabytes = toTenths(bytes, 1024 ** 3, rounding);
  return Number(gigabytes) < 1024 ? `${gigabytes} GB` : `${toTenths(bytes, 1024 ** 4, rounding)} TB`;
}
function toTenths(bytes, unitBytes, rounding) {
  if (rounding === void 0) {
    return (bytes / unitBytes).toFixed(1);
  }
  const tenths = bytes * 10 / unitBytes;
  return ((rounding === "up" ? Math.ceil(tenths) : Math.floor(tenths)) / 10).toFixed(1);
}

// src/shared/file-content/node-bounded-file-reader.ts
var MIN_GROWTH_BYTES = 64 * 1024;
var NodeFileReadTooLargeError = class extends Error {
  constructor(observedBytes, maxBytes) {
    super(
      `File too large: ${formatFileSize(observedBytes)} exceeds ${formatFileSize(maxBytes)} limit`
    );
    this.observedBytes = observedBytes;
    this.maxBytes = maxBytes;
    this.name = "NodeFileReadTooLargeError";
  }
  observedBytes;
  maxBytes;
};
var NodeFileNotRegularError = class extends Error {
  constructor() {
    super("Expected a regular file");
    this.name = "NodeFileNotRegularError";
  }
};
function validateSize(size2, maxBytes) {
  if (!Number.isSafeInteger(size2) || size2 < 0) {
    throw new Error("File has an invalid byte size");
  }
  if (size2 > maxBytes) {
    throw new NodeFileReadTooLargeError(size2, maxBytes);
  }
}
function readNodeFileSyncWithinLimit(filePath, maxBytes, options = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("File read limit must be a non-negative safe integer");
  }
  if (options.regularFileOnly && !(0, import_node_fs.statSync)(filePath).isFile()) {
    throw new NodeFileNotRegularError();
  }
  const flags = options.regularFileOnly ? import_node_fs.constants.O_RDONLY | (process.platform === "win32" ? 0 : import_node_fs.constants.O_NONBLOCK) : "r";
  const descriptor = (0, import_node_fs.openSync)(filePath, flags);
  try {
    const stats = (0, import_node_fs.fstatSync)(descriptor);
    if (options.regularFileOnly && !stats.isFile()) {
      throw new NodeFileNotRegularError();
    }
    validateSize(stats.size, maxBytes);
    let buffer = Buffer.allocUnsafe(stats.size || Math.min(MIN_GROWTH_BYTES, maxBytes));
    let offset = 0;
    while (true) {
      while (offset < buffer.length) {
        const bytesRead2 = (0, import_node_fs.readSync)(descriptor, buffer, offset, buffer.length - offset, offset);
        if (bytesRead2 === 0) {
          return { buffer: buffer.subarray(0, offset), stats };
        }
        offset += bytesRead2;
      }
      const probe = Buffer.allocUnsafe(1);
      const bytesRead = (0, import_node_fs.readSync)(descriptor, probe, 0, 1, offset);
      if (bytesRead === 0) {
        return { buffer: buffer.subarray(0, offset), stats };
      }
      if (offset >= maxBytes) {
        throw new NodeFileReadTooLargeError(offset + bytesRead, maxBytes);
      }
      const nextCapacity = Math.min(
        maxBytes,
        Math.max(MIN_GROWTH_BYTES, buffer.length * 2, offset + bytesRead)
      );
      const expanded = Buffer.allocUnsafe(nextCapacity);
      buffer.copy(expanded, 0, 0, offset);
      expanded[offset] = probe[0];
      buffer = expanded;
      offset += bytesRead;
    }
  } finally {
    (0, import_node_fs.closeSync)(descriptor);
  }
}

// src/shared/secure-storage/secure-file.ts
var import_node_crypto3 = require("node:crypto");
var import_node_fs6 = require("node:fs");
var import_node_path3 = require("node:path");

// src/shared/file-write/windows-retry-file-operations.ts
var import_node_fs2 = require("node:fs");
var DEFAULT_ATTEMPTS = 6;
function renameFileWithWindowsRetry(source, target, isCurrent = () => true, attempts = DEFAULT_ATTEMPTS) {
  for (let attempt = 1; ; attempt++) {
    if (!isCurrent()) {
      return false;
    }
    try {
      (0, import_node_fs2.renameSync)(source, target);
      return true;
    } catch (error2) {
      if (!shouldRetryFileOperation(error2, attempt, attempts)) {
        throw error2;
      }
      sleepSync(attempt * 50);
    }
  }
}
function shouldRetryFileOperation(error2, attempt, attempts = DEFAULT_ATTEMPTS) {
  return process.platform === "win32" && attempt < attempts && error2 instanceof Error && "code" in error2 && (error2.code === "EPERM" || error2.code === "EACCES" || error2.code === "EBUSY");
}
var sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

// src/shared/secure-storage/secure-path-hardening-cache.ts
var SECURE_PATH_HARDENING_CACHE_MAX_ENTRIES = 1024;
var SECURE_PATH_HARDENING_CACHE_KEY_MAX_BYTES = 64 * 1024;
var SECURE_PATH_HARDENING_CACHE_KEYS_MAX_BYTES = 512 * 1024;
var DEFAULT_HARDENING_CACHE_BOUNDS = {
  maxEntries: SECURE_PATH_HARDENING_CACHE_MAX_ENTRIES,
  maxKeyBytes: SECURE_PATH_HARDENING_CACHE_KEY_MAX_BYTES,
  maxTotalKeyBytes: SECURE_PATH_HARDENING_CACHE_KEYS_MAX_BYTES
};
var SecurePathHardeningCache = class {
  constructor(bounds) {
    this.bounds = bounds;
  }
  bounds;
  entries = /* @__PURE__ */ new Map();
  retainedKeyBytes = 0;
  get(path) {
    const retained = this.entries.get(path);
    if (!retained) {
      return void 0;
    }
    this.entries.delete(path);
    this.entries.set(path, retained);
    return retained.value;
  }
  set(path, value) {
    const keyBytes = Buffer.byteLength(path, "utf8");
    this.delete(path);
    if (keyBytes > this.bounds.maxKeyBytes || keyBytes > this.bounds.maxTotalKeyBytes || this.bounds.maxEntries <= 0) {
      return false;
    }
    while (this.entries.size >= this.bounds.maxEntries || this.retainedKeyBytes + keyBytes > this.bounds.maxTotalKeyBytes) {
      const oldest = this.entries.keys().next().value;
      if (oldest === void 0) {
        return false;
      }
      this.delete(oldest);
    }
    this.entries.set(path, { value, keyBytes });
    this.retainedKeyBytes += keyBytes;
    return true;
  }
  delete(path) {
    const retained = this.entries.get(path);
    if (!retained) {
      return;
    }
    this.entries.delete(path);
    this.retainedKeyBytes -= retained.keyBytes;
  }
  clear() {
    this.entries.clear();
    this.retainedKeyBytes = 0;
  }
  state() {
    return {
      entries: this.entries.size,
      keyBytes: this.retainedKeyBytes,
      paths: [...this.entries.keys()]
    };
  }
};

// src/shared/secure-storage/secure-path-hardening-report.ts
var consoleReporter = (entry) => {
  if (entry.stage === "recovered") {
    console.info("[secure-path.windows-acl] path hardening recovered", entry);
    return;
  }
  console.warn("[secure-path.windows-acl] failed to restrict path", entry);
};
var reportEntry = consoleReporter;
function reportSecurePathHardening(targetPath, stage, detail) {
  try {
    reportEntry({ targetPath, stage, detail: detail.trim().slice(0, 500) });
  } catch {
  }
}

// src/shared/secure-storage/secure-path-hardening-retry-budget.ts
var HARDENING_RETRY_FLOOR_MS = 6e4;
var HARDENING_RETRY_CEILING_MS = 30 * 6e4;
var monotonicNowMs = () => performance.now();
var HARDENING_THROTTLE_ANNOUNCE_AFTER = 3;
function hardeningRetryDelayMs(attempts) {
  return Math.min(HARDENING_RETRY_FLOOR_MS * 2 ** (attempts - 1), HARDENING_RETRY_CEILING_MS);
}
var hardeningFailures = null;
function failures() {
  hardeningFailures ??= new SecurePathHardeningCache(
    DEFAULT_HARDENING_CACHE_BOUNDS
  );
  return hardeningFailures;
}
function mayAttemptHardening(targetPath) {
  const failure2 = failures().get(targetPath);
  if (!failure2) {
    return true;
  }
  return monotonicNowMs() - failure2.at >= hardeningRetryDelayMs(failure2.attempts);
}
function recordHardeningOutcome(targetPath, restricted) {
  const previous = failures().get(targetPath);
  if (restricted) {
    failures().delete(targetPath);
    if (previous && previous.attempts >= HARDENING_THROTTLE_ANNOUNCE_AFTER) {
      reportSecurePathHardening(
        targetPath,
        "recovered",
        `hardening succeeded again after ${previous.attempts} consecutive failures`
      );
    }
    return;
  }
  const attempts = (previous?.attempts ?? 0) + 1;
  failures().set(targetPath, { at: monotonicNowMs(), attempts });
  if (attempts === HARDENING_THROTTLE_ANNOUNCE_AFTER) {
    reportSecurePathHardening(
      targetPath,
      "throttled",
      `hardening failed ${attempts} times; backing off toward one retry per ${HARDENING_RETRY_CEILING_MS / 6e4} minutes until it succeeds`
    );
  }
}

// src/shared/secure-storage/secure-path-windows-acl.ts
var import_node_fs4 = require("node:fs");

// src/shared/secure-storage/windows-security-addon.ts
var import_node_fs3 = require("node:fs");
var import_node_module = require("node:module");
var import_node_path2 = require("node:path");
var import_node_url = require("node:url");

// src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts
var ORCAD_WINDOWS_SECURITY_FILENAME = "windows-security.node";
var ORCAD_PROCESS_QUERY_FILENAME = "bin/orca-process-query";
var ORCAD_PROCESS_QUERY_SHA256_FILENAME = `${ORCAD_PROCESS_QUERY_FILENAME}.sha256`;
var ORCAD_SERVER_TARGET_FILENAME = ".server-target";
var ORCAD_NODE_RUNTIME_MARKER_FILENAME = ".runtime-node";
var ORCAD_NODE_PTY_DIR = "node_modules/node-pty";
var ORCAD_CLI_ENTRY_FILENAME = "out/cli/index.js";
var ORCAD_CLI_PACKAGE_FILENAME = "out/package.json";
var ORCAD_NODE_PTY_JS_ARTIFACTS = [
  "package.json",
  "lib/conpty_console_list_agent.js",
  "lib/eventEmitter2.js",
  "lib/index.js",
  "lib/interfaces.js",
  "lib/shared/conout.js",
  "lib/terminal.js",
  "lib/types.js",
  "lib/unixTerminal.js",
  "lib/utils.js",
  "lib/windowsConoutConnection.js",
  "lib/windowsPtyAgent.js",
  "lib/windowsTerminal.js",
  "lib/worker/conoutSocketWorker.js"
].map((file) => `${ORCAD_NODE_PTY_DIR}/${file}`);
var ORCAD_PARCEL_WATCHER_ENTRY = "node_modules/@parcel/watcher/index.js";
var ORCAD_PARCEL_WATCHER_NATIVE = "node_modules/@parcel/watcher/watcher.node";
var ORCAD_EMOJI_SHORTCODE_DATASET = "node_modules/emojibase-data/en/shortcodes/emojibase.json";
var ORCAD_PDF_CHARACTER_MAPS_FILENAME = "google-pdf-character-maps.br";
var ORCAD_LAUNCHER_FILENAME = "orcad.js";
var ORCAD_SERVER_ENTRY_FILENAME = "orcad-server.js";
var ORCAD_BOOT_FILENAME = "orcad-boot.js";
var ORCAD_FOREIGN_SQLITE_READER_ENTRY = "foreign-sqlite-reader-entry.js";
var ORCAD_PORT_SCAN_COMMAND_WORKER_ENTRY = "port-scan-command-worker-entry.js";
var ORCAD_SESSION_SCANNER_SERVICE_ENTRY = "session-scanner-service-entry.js";
var ORCAD_SESSION_SEARCH_WORKER_ENTRY = "session-search-worker-entry.js";
var ORCAD_COMPUTER_SIDECAR_ENTRY = "computer-sidecar.js";
var ORCAD_COMPUTER_USE_RUNTIME_ARTIFACTS = [
  "computer-use-linux/runtime.py",
  "computer-use-windows/runtime.ps1"
];
var ORCAD_RIPGREP_LICENSE_ARTIFACTS = [
  "ripgrep/licenses/JEMALLOC-COPYING",
  "ripgrep/licenses/LICENSE-MIT",
  "ripgrep/licenses/LLVM-LIBUNWIND-LICENSE.TXT",
  "ripgrep/licenses/MUSL-COPYRIGHT",
  "ripgrep/licenses/PCRE2-LICENCE.md",
  "ripgrep/licenses/README.md",
  "ripgrep/licenses/RUST-CRATE-NOTICES.txt",
  "ripgrep/licenses/SLJIT-LICENSE",
  "ripgrep/licenses/UNLICENSE"
];
var ORCAD_PLUGIN_AUTHORING_ARTIFACTS = [
  "declarative/orca.d.ts",
  "declarative/orca-components.d.ts",
  "declarative/orca-components-layout.d.ts",
  "declarative/orca-components-data.d.ts",
  "declarative/orca-runtime.mjs",
  "declarative/orca-testing.mjs",
  "declarative/orca-test-hooks.mjs",
  "declarative/orca-test-register.mjs",
  "types/orca-host.d.ts",
  "types/orca-frame.d.ts",
  "types/orca-worker.d.ts",
  "types/orca-services.d.ts",
  "types/orca-testing.d.ts"
].map((file) => `resources/plugins/${file}`);
var ORCAD_NATIVE_CHAT_VISUALS_ARTIFACTS = [
  "native-chat-visuals/.claude-plugin/plugin.json",
  "native-chat-visuals/skills/orca-chat-visuals/SKILL.md"
];
var ORCAD_MOBILE_WEB_DIR = "out/mobile-web";
var ORCAD_MOBILE_WEB_MANIFEST = `${ORCAD_MOBILE_WEB_DIR}/manifest.json`;
var ORCAD_ARTIFACTS = [
  { filename: ORCAD_CLI_ENTRY_FILENAME },
  { filename: ORCAD_CLI_PACKAGE_FILENAME },
  { filename: ORCAD_LAUNCHER_FILENAME },
  // Loaded by the launcher on the pinned Node; it verifies and starts the server.
  { filename: ORCAD_BOOT_FILENAME },
  { filename: ORCAD_SERVER_ENTRY_FILENAME },
  // Forked so a native @parcel/watcher fault kills the child, not the server.
  { filename: "parcel-watcher-process-entry.js" },
  // Forked so PTYs outlive the runtime process; its absence makes every restart destructive.
  { filename: "daemon-entry.js" },
  { filename: "runtime-environment-store-worker-entry.js" },
  { filename: "profile-state-writer-worker-entry.js" },
  { filename: "profile-state-backup-worker-entry.js" },
  { filename: "command-path-directory-worker-entry.js" },
  // Worker thread that reads other apps' SQLite (the OpenCode binder and history) off the event loop.
  { filename: ORCAD_FOREIGN_SQLITE_READER_ENTRY },
  { filename: "journal-sql-worker-entry.js" },
  { filename: "journal-sql-reader-entry.js" },
  // Terminal agent identity SQL runs in this worker thread, off the hook server's loop.
  { filename: "agent-identity-worker-entry.js" },
  // Bot stores' SQL (items) runs in this worker thread, off the event loop.
  { filename: "bots-db-worker-entry.js" },
  // Codex launch trust grants edit configs and the ownership ledger in this worker thread.
  { filename: "codex-project-trust-worker-entry.js" },
  { filename: "codex-history-disk-usage-worker-entry.js" },
  { filename: "codex-account-copies-worker-entry.js" },
  // Routine GitHub cache saves commit in this worker thread, off the event loop.
  { filename: "github-cache-writer-worker-entry.js" },
  { filename: "codex-rollout-history-references-worker-entry.js" },
  // Orchestration read queries (connector worker activity) run in this worker thread, off the event loop.
  { filename: "orchestration-reader-entry.js" },
  { filename: "page-metadata-worker-entry.js" },
  { filename: ORCAD_PORT_SCAN_COMMAND_WORKER_ENTRY },
  // Forked so transcript parsing stays off the server's event loop.
  { filename: ORCAD_SESSION_SCANNER_SERVICE_ENTRY },
  // Forked so a stalled WSL UNC syscall can be killed without pinning libuv threads.
  { filename: "wsl-transcript-fs-process-entry.js" },
  // Session search queries run in a worker thread, also off the event loop.
  { filename: ORCAD_SESSION_SEARCH_WORKER_ENTRY },
  // Account worker threads keep CLI probes and Claude setup off the event loop.
  { filename: "worker-thread-child-process-entry.js" },
  { filename: "speech-migration-worker-entry.js" },
  { filename: "claude-profile-setup-worker-entry.js" },
  // Claude fork and rewind copy a transcript in a worker thread, off the event loop.
  { filename: "claude-conversation-fork-worker-entry.js" },
  // Stats & Usage scans this host's agent transcripts in a worker thread, off the event loop.
  { filename: "usage-scan-worker-entry.js" },
  { filename: "workspace-space-scan-worker-entry.js" },
  // Dictation loads the recognizer named by orca serve (#31174).
  { filename: "stt-worker.js" },
  // Reads a Drive PDF's text off the event loop for `orca drive read`.
  { filename: "google-pdf-text-worker-entry.js" },
  { filename: ORCAD_PDF_CHARACTER_MAPS_FILENAME },
  // Lists sites with cookies in a source browser profile off the event loop.
  { filename: "browser-cookie-source-sites-worker-entry.js" },
  // The forked computer sidecar finds platform runtimes beside itself (#31777).
  { filename: ORCAD_COMPUTER_SIDECAR_ENTRY },
  ...ORCAD_COMPUTER_USE_RUNTIME_ARTIFACTS.map((filename) => ({ filename })),
  // Target-specific even when the JavaScript bundle is shared across packaged slots.
  { filename: ORCAD_SERVER_TARGET_FILENAME },
  // orcad never depends on a host runtime or host-installed native module.
  { filename: ORCAD_NODE_RUNTIME_MARKER_FILENAME },
  { filename: ORCAD_PARCEL_WATCHER_ENTRY },
  { filename: ORCAD_PARCEL_WATCHER_NATIVE },
  { filename: ORCAD_EMOJI_SHORTCODE_DATASET },
  ...ORCAD_NODE_PTY_JS_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_RIPGREP_LICENSE_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_NATIVE_CHAT_VISUALS_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_PLUGIN_AUTHORING_ARTIFACTS.map((filename) => ({ filename })),
  // Missing page suppresses mobileWeb.bundle.v1, leaving paired phones without a page.
  { filename: ORCAD_MOBILE_WEB_MANIFEST }
];

// src/shared/runtime/bun-compiled-executable.ts
var BUN_VIRTUAL_PATH_RE = /^(?:\/\$bunfs\/|(?:\\\\\?\\)?[A-Za-z]:[\\/](?:~BUN|\$bunfs)[\\/])/i;
function isBunVirtualPath(scriptPath) {
  return typeof scriptPath === "string" && BUN_VIRTUAL_PATH_RE.test(scriptPath);
}
function readBunMain() {
  return typeof Bun !== "undefined" && typeof Bun.main === "string" ? Bun.main : void 0;
}
function isBunCompiledExecutable(scriptPath) {
  if (!("bun" in process.versions)) {
    return false;
  }
  if (scriptPath !== void 0) {
    return isBunVirtualPath(scriptPath);
  }
  return isBunVirtualPath(process.argv[1]) || isBunVirtualPath(readBunMain());
}

// src/shared/runtime/install-sibling-require.ts
var import_node_path = require("node:path");

// src/shared/runtime/desktop-bun-aot-runtime.ts
var ORCA_APP_RESOURCES_PATH_ENV = "ORCA_APP_RESOURCES_PATH";
var DAEMON_JIT_HELPERS = {
  linux: "linux-daemon-v4",
  // Falling back to Node is slow on Intel, so it ramps apart.
  darwin: process.arch === "x64" ? "macos-daemon-v5-x64" : "macos-daemon-v5",
  win32: "windows-daemon-v4"
};

// src/shared/runtime/install-sibling-require.ts
function compiledSiblingBaseDir() {
  const resourcesDir = process.env[ORCA_APP_RESOURCES_PATH_ENV]?.trim();
  if (resourcesDir && (0, import_node_path.isAbsolute)(resourcesDir)) {
    return resourcesDir;
  }
  return (0, import_node_path.dirname)(process.execPath);
}
function installSiblingDir(fallbackDir) {
  return isBunCompiledExecutable() ? compiledSiblingBaseDir() : fallbackDir;
}

// src/shared/secure-storage/windows-security-addon.ts
var WINDOWS_FILE_ALL_ACCESS = 2032127;
var compiledExecutable = isBunCompiledExecutable();
var nativeLookupDirectory = compiledExecutable ? installSiblingDir((0, import_node_path2.dirname)(process.execPath)) : (0, import_node_path2.basename)(__dirname) === "secure-storage" && ((0, import_node_path2.basename)(__filename) === "windows-security-addon.ts" || (0, import_node_path2.basename)(__filename) === "windows-security-addon.js") ? (0, import_node_path2.join)(__dirname, "..") : __dirname;
var requireFromHere = (0, import_node_module.createRequire)(
  compiledExecutable ? (0, import_node_path2.join)(nativeLookupDirectory, "package.json") : nativeLookupDirectory === __dirname ? __filename : new URL(`../${(0, import_node_path2.basename)(__filename)}`, (0, import_node_url.pathToFileURL)(__filename))
);
var loaded = null;
function loadWindowsSecurity() {
  loaded ??= loadOnce();
  return loaded;
}
function loadOnce() {
  if (process.platform !== "win32") {
    return { error: `unsupported on ${process.platform}` };
  }
  const failures2 = [];
  const candidates = [
    () => (0, import_node_path2.join)(nativeLookupDirectory, ORCAD_WINDOWS_SECURITY_FILENAME),
    ...compiledExecutable ? [] : [() => (0, import_node_path2.join)(nativeLookupDirectory, "..", "..", ORCAD_WINDOWS_SECURITY_FILENAME)],
    () => trustedPackagePath(requireFromHere.resolve("@orca/windows-security"), appRoots())
  ];
  for (const candidate of candidates) {
    try {
      const modulePath = candidate();
      return { ...prepare(requireFromHere(modulePath)), modulePath };
    } catch (error2) {
      failures2.push(errorMessage(error2));
    }
  }
  return { error: failures2.join("; ") };
}
function appRoots() {
  if (compiledExecutable) {
    return [nativeLookupDirectory];
  }
  const checkout = (0, import_node_path2.basename)(nativeLookupDirectory) === "chunks" ? (0, import_node_path2.join)(nativeLookupDirectory, "..", "..", "..") : (0, import_node_path2.join)(nativeLookupDirectory, "..", "..");
  return "resourcesPath" in process && typeof process.resourcesPath === "string" ? [process.resourcesPath, checkout] : [checkout];
}
function trustedPackagePath(resolved, roots) {
  const real = (0, import_node_fs3.realpathSync)(resolved);
  if (roots.some((root) => isInsidePackageRoot(real, (0, import_node_fs3.realpathSync)(root)))) {
    return real;
  }
  throw new Error(`refusing @orca/windows-security outside the app: ${real}`);
}
function isInsidePackageRoot(real, root) {
  const fromRoot = (0, import_node_path2.relative)(root, real);
  return fromRoot !== "" && !fromRoot.startsWith("..") && !(0, import_node_path2.isAbsolute)(fromRoot);
}
function prepare(raw) {
  const writes = /* @__PURE__ */ new Map();
  const inPathOrder = (path, write) => {
    const namespaced = (0, import_node_path2.toNamespacedPath)(path);
    const key = namespaced.toLowerCase();
    const run = () => write(namespaced);
    const next = (writes.get(key) ?? Promise.resolve()).then(run, run);
    const settled = next.catch(() => void 0);
    writes.set(key, settled);
    void settled.then(() => {
      if (writes.get(key) === settled) {
        writes.delete(key);
      }
    });
    return next;
  };
  return {
    userSid: raw.currentUserSid(),
    addon: {
      getDaclAces: (path) => raw.getDaclAces((0, import_node_path2.toNamespacedPath)(path)),
      setDaclSddl: (path, sddl) => raw.setDaclSddl((0, import_node_path2.toNamespacedPath)(path), sddl),
      setDaclSddlAsync: (path, sddl) => inPathOrder(path, (namespaced) => raw.setDaclSddlAsync(namespaced, sddl)),
      createFileWithDacl: (path, sddl, data, strict) => raw.createFileWithDacl((0, import_node_path2.toNamespacedPath)(path), sddl, data, strict),
      readFileWithDacl: (path, maxBytes) => raw.readFileWithDacl((0, import_node_path2.toNamespacedPath)(path), maxBytes),
      readGenericCredential: (target) => raw.readGenericCredential(target),
      writeGenericCredential: (target, user, data) => raw.writeGenericCredential(target, user, data),
      compareAndWriteGenericCredential: (target, user, data, expected) => {
        if (typeof raw.compareAndWriteGenericCredential !== "function") {
          throw new Error("compareAndWriteGenericCredential is unavailable in windows-security");
        }
        return raw.compareAndWriteGenericCredential(target, user, data, expected);
      },
      grantAccess: (path, sid, mask, options) => raw.grantAccess((0, import_node_path2.toNamespacedPath)(path), sid, mask, options),
      grantAccessAsync: (path, sid, mask, options) => inPathOrder(path, (namespaced) => raw.grantAccessAsync(namespaced, sid, mask, options)),
      clearStdHandleInheritance: () => raw.clearStdHandleInheritance(),
      spawnDetachedIsolated: (file, commandLine, cwd, environmentBlock, onExit) => raw.spawnDetachedIsolated(file, commandLine, cwd, environmentBlock, onExit),
      spawnDetachedAppIsolated: (file, commandLine, cwd, environmentBlock, onExit) => raw.spawnDetachedAppIsolated(file, commandLine, cwd, environmentBlock, onExit),
      isolatedSpawnBreaksAwayFromJob: () => raw.isolatedSpawnBreaksAwayFromJob(),
      tcpClientOwnerAsync: (clientHost, clientPort, serverHost, serverPort) => raw.tcpClientOwnerAsync(clientHost, clientPort, serverHost, serverPort),
      driveConnectionsAsync: async (letters) => {
        if (typeof raw.driveConnectionsAsync !== "function") {
          throw new Error("driveConnectionsAsync is unavailable in windows-security");
        }
        return raw.driveConnectionsAsync(letters);
      },
      processResourcesAsync: async () => {
        if (typeof raw.processResourcesAsync !== "function") {
          throw new Error("processResourcesAsync is unavailable in windows-security");
        }
        return raw.processResourcesAsync();
      },
      // hasNativeExport catches a stale PACKAGE binary too: index.js always defines the forwarder,
      // so a plain typeof check would pass and the native call would throw a bare TypeError instead.
      dpapiUnprotectData: (blob) => {
        if (typeof raw.dpapiUnprotectData !== "function" || raw.hasNativeExport?.("dpapiUnprotectData") === false) {
          throw new Error(
            "dpapiUnprotectData is unavailable in windows-security; rebuild the addon"
          );
        }
        return raw.dpapiUnprotectData(blob);
      },
      dpapiProtectData: (data) => {
        if (typeof raw.dpapiProtectData !== "function" || raw.hasNativeExport?.("dpapiProtectData") === false) {
          throw new Error("dpapiProtectData is unavailable in windows-security; rebuild the addon");
        }
        return raw.dpapiProtectData(data);
      },
      // Staged orcad binaries are loaded directly (.node) without index.js's hasNativeExport wrapper.
      hasNativeExport: (name) => typeof raw.hasNativeExport === "function" ? raw.hasNativeExport(name) : typeof Object.getOwnPropertyDescriptor(raw, name)?.value === "function"
    }
  };
}

// src/shared/secure-storage/windows-secure-dacl.ts
var LOCAL_SYSTEM_SID = "S-1-5-18";
var BUILTIN_ADMINISTRATORS_SID = "S-1-5-32-544";
var ACCESS_ALLOWED_ACE_TYPE = 0;
var ACCESS_DENIED_ACE_TYPE = 1;
var OBJECT_INHERIT_ACE = 1;
var CONTAINER_INHERIT_ACE = 2;
var INHERIT_ONLY_ACE = 8;
var GENERIC_ALL = 268435456;
function hardenedDaclSddl(userSid, isDirectory) {
  const flags = isDirectory ? "OICI" : "";
  return `D:P(A;${flags};FA;;;${LOCAL_SYSTEM_SID})(A;${flags};FA;;;${BUILTIN_ADMINISTRATORS_SID})(A;${flags};FA;;;${userSid})`;
}
function findSecureDaclViolation(dacl, userSid, isDirectory) {
  const privateViolation = findPrivateDaclViolation(dacl, userSid);
  if (privateViolation || !dacl) {
    return privateViolation;
  }
  if (!dacl.protected) {
    return "DACL is not protected; the parent still propagates into it";
  }
  const inheritsToChildren = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
  const usable = dacl.aces.some(
    (ace) => ace.type === ACCESS_ALLOWED_ACE_TYPE && ace.sid === userSid && (ace.flags & INHERIT_ONLY_ACE) === 0 && ((ace.mask & GENERIC_ALL) !== 0 || (ace.mask & WINDOWS_FILE_ALL_ACCESS) === WINDOWS_FILE_ALL_ACCESS) && (!isDirectory || (ace.flags & inheritsToChildren) === inheritsToChildren)
  );
  return usable ? null : `missing full control for ${userSid}`;
}
function findPrivateDaclViolation(dacl, userSid) {
  if (!dacl) {
    return "the path has a NULL DACL, which grants everyone everything";
  }
  const unsupported = dacl.aces.find(
    (ace) => ace.type !== ACCESS_ALLOWED_ACE_TYPE && ace.type !== ACCESS_DENIED_ACE_TYPE
  );
  if (unsupported) {
    return `unsupported ACE type ${unsupported.type}`;
  }
  const allowed = /* @__PURE__ */ new Set([userSid, LOCAL_SYSTEM_SID, BUILTIN_ADMINISTRATORS_SID]);
  const stranger = dacl.aces.find(
    (ace) => ace.type === ACCESS_ALLOWED_ACE_TYPE && !allowed.has(ace.sid ?? "")
  );
  if (stranger) {
    return `unexpected rule for ${stranger.sid}`;
  }
  return null;
}

// src/shared/secure-storage/secure-path-windows-acl.ts
function restrictWindowsDirectory(dirPath) {
  const security = securityFor(dirPath);
  return security ? restrictAsync(security, dirPath, true) : Promise.resolve(false);
}
async function restrictAsync(security, targetPath, isDirectory) {
  if (violationOf(security, targetPath, isDirectory) === null) {
    return true;
  }
  try {
    await security.addon.setDaclSddlAsync(
      targetPath,
      hardenedDaclSddl(security.userSid, isDirectory)
    );
  } catch (error2) {
    reportSecurePathHardening(targetPath, "apply", String(error2));
    return false;
  }
  return verifyAfterApply(security, targetPath, isDirectory);
}
function restrictWindowsPathSync(targetPath, isDirectory) {
  const security = securityFor(targetPath);
  if (!security) {
    return false;
  }
  if (violationOf(security, targetPath, isDirectory) === null) {
    return true;
  }
  try {
    security.addon.setDaclSddl(targetPath, hardenedDaclSddl(security.userSid, isDirectory));
  } catch (error2) {
    reportSecurePathHardening(targetPath, "apply", String(error2));
    return false;
  }
  return verifyAfterApply(security, targetPath, isDirectory);
}
function writeRestrictedWindowsFile(targetPath, contents, strict = false, options = {}) {
  const security = securityFor(targetPath);
  if (!security) {
    if (strict) {
      throw new Error("Private Windows credential-file protection is unavailable.");
    }
    if (!options.ownerOnly) {
      (0, import_node_fs4.writeFileSync)(targetPath, contents, { encoding: "utf-8", mode: 384 });
    }
    return false;
  }
  const data = typeof contents === "string" ? Buffer.from(contents, "utf-8") : contents;
  const sddl = hardenedDaclSddl(security.userSid, false);
  if (!options.ownerOnly) {
    security.addon.createFileWithDacl(targetPath, sddl, data, strict);
    return verifyAfterApply(security, targetPath, false);
  }
  security.addon.createFileWithDacl(targetPath, sddl, Buffer.alloc(0), strict);
  if (!verifyAfterApply(security, targetPath, false)) {
    return false;
  }
  (0, import_node_fs4.writeFileSync)(targetPath, data, { flag: "r+" });
  return true;
}
function verifyAfterApply(security, targetPath, isDirectory) {
  const invalid = violationOf(security, targetPath, isDirectory);
  if (invalid) {
    reportSecurePathHardening(targetPath, "verify", invalid);
    return false;
  }
  return true;
}
function violationOf(security, targetPath, isDirectory) {
  try {
    return findSecureDaclViolation(
      security.addon.getDaclAces(targetPath),
      security.userSid,
      isDirectory
    );
  } catch (error2) {
    return String(error2);
  }
}
var reportedLoadFailure = false;
function securityFor(targetPath) {
  const loaded2 = loadWindowsSecurity();
  if ("error" in loaded2) {
    if (!reportedLoadFailure) {
      reportedLoadFailure = true;
      reportSecurePathHardening(targetPath, "addon", loaded2.error);
    }
    return null;
  }
  return loaded2;
}

// src/shared/secure-storage/secure-path-metadata-snapshot.ts
var import_node_fs5 = require("node:fs");
function getHardenedPathCacheEntry(targetPath, isDirectory) {
  try {
    const stats = (0, import_node_fs5.statSync)(targetPath);
    if (stats.isDirectory() !== isDirectory) {
      return null;
    }
    return {
      isDirectory,
      dev: stats.dev,
      ino: stats.ino,
      size: stats.size,
      // Special bits included: a setuid/setgid/sticky bit is drift that hardening must clear.
      mode: stats.mode & 4095,
      ctimeMs: stats.ctimeMs,
      mtimeMs: stats.mtimeMs,
      birthtimeMs: stats.birthtimeMs
    };
  } catch {
    return null;
  }
}
function hardenedPathCacheEntriesMatch(a, b) {
  return a.isDirectory === b.isDirectory && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mode === b.mode && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs && a.birthtimeMs === b.birthtimeMs;
}

// src/shared/secure-storage/secure-file.ts
var UNSUPPORTED_FSYNC_CODES = /* @__PURE__ */ new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP"]);
function isUnsupportedFsyncError(error2) {
  const code = error2 instanceof Error && "code" in error2 ? error2.code : void 0;
  return typeof code === "string" && UNSUPPORTED_FSYNC_CODES.has(code);
}
var hardenedPathsThisProcess = new SecurePathHardeningCache(
  DEFAULT_HARDENING_CACHE_BOUNDS
);
var hardenedDirectoryPathsThisProcess = new SecurePathHardeningCache(
  DEFAULT_HARDENING_CACHE_BOUNDS
);
function hardenWindowsDirectoryOnce(dirPath) {
  if (hardenedDirectoryPathsThisProcess.get(dirPath) || !mayAttemptHardening(dirPath)) {
    return;
  }
  hardenedDirectoryPathsThisProcess.set(dirPath, true);
  void restrictWindowsDirectory(dirPath).then((restricted) => {
    recordHardeningOutcome(dirPath, restricted);
    if (!restricted) {
      hardenedDirectoryPathsThisProcess.delete(dirPath);
    }
  });
}
function hardenSecurePathOnce(targetPath, isDirectory) {
  if (isDirectory && process.platform === "win32") {
    hardenWindowsDirectoryOnce(targetPath);
    return true;
  }
  const currentEntry = getHardenedPathCacheEntry(targetPath, isDirectory);
  if (!currentEntry) {
    hardenedPathsThisProcess.delete(targetPath);
  }
  const cachedEntry = hardenedPathsThisProcess.get(targetPath);
  if (currentEntry && cachedEntry && hardenedPathCacheEntriesMatch(currentEntry, cachedEntry)) {
    return true;
  }
  if (process.platform === "win32") {
    return hardenExistingWindowsFile(targetPath);
  }
  const mode = isDirectory ? 448 : 384;
  if (currentEntry?.mode === mode) {
    hardenedPathsThisProcess.set(targetPath, currentEntry);
    return true;
  }
  (0, import_node_fs6.chmodSync)(targetPath, mode);
  rememberHardenedPath(targetPath, isDirectory);
  return true;
}
function hardenExistingWindowsFile(targetPath) {
  if (!mayAttemptHardening(targetPath)) {
    return false;
  }
  const restricted = restrictWindowsPathSync(targetPath, false);
  recordHardeningOutcome(targetPath, restricted);
  if (restricted) {
    rememberHardenedPath(targetPath, false);
  }
  return restricted;
}
function writeSecureJsonFile(targetPath, value, options = {}) {
  return writeSecureFile(targetPath, JSON.stringify(value, null, 2), options);
}
function writeSecureFile(targetPath, contents, options = {}) {
  const dir = (0, import_node_path3.dirname)(targetPath);
  if (!(0, import_node_fs6.existsSync)(dir)) {
    (0, import_node_fs6.mkdirSync)(dir, { recursive: true, mode: 448 });
  }
  hardenSecurePathOnce(dir, true);
  const tmpFile = `${targetPath}.${process.pid}.${Date.now()}.${(0, import_node_crypto3.randomBytes)(4).toString("hex")}.tmp`;
  try {
    const restricted = process.platform === "win32" ? writeRestrictedWindowsFile(tmpFile, contents, false, { ownerOnly: options.ownerOnly }) : writeModeRestrictedFile(tmpFile, contents);
    if (options.ownerOnly && !restricted) {
      (0, import_node_fs6.rmSync)(tmpFile, { force: true });
      return false;
    }
    if (options.durable) {
      fsyncFileSync(tmpFile, { allowUnsupported: options.durable === "compatible" });
    }
    if (!renameFileWithWindowsRetry(tmpFile, targetPath, options.shouldPublish)) {
      (0, import_node_fs6.rmSync)(tmpFile, { force: true });
      return false;
    }
    options.onPublished?.();
    if (restricted) {
      rememberHardenedPath(targetPath, false);
      recordHardeningOutcome(targetPath, true);
    }
    if (options.durable) {
      bestEffortFsyncDirectorySync(dir, { diagnoseOnly: options.durable === "compatible" });
    }
    return restricted;
  } catch (error2) {
    (0, import_node_fs6.rmSync)(tmpFile, { force: true });
    throw error2;
  }
}
function writeModeRestrictedFile(tmpFile, contents) {
  (0, import_node_fs6.writeFileSync)(tmpFile, contents, { encoding: "utf-8", mode: 384 });
  (0, import_node_fs6.chmodSync)(tmpFile, 384);
  return true;
}
function fsyncPathSync(path, flags, allowUnsupported = false) {
  const descriptor = (0, import_node_fs6.openSync)(path, flags);
  try {
    try {
      (0, import_node_fs6.fsyncSync)(descriptor);
    } catch (error2) {
      if (allowUnsupported && isUnsupportedFsyncError(error2)) {
        console.warn(
          `[secure-file] File sync unsupported for ${path}; continuing without flush:`,
          error2
        );
        return;
      }
      throw error2;
    }
  } finally {
    (0, import_node_fs6.closeSync)(descriptor);
  }
}
function fsyncFileSync(path, options = {}) {
  fsyncPathSync(path, process.platform === "win32" ? "r+" : "r", options.allowUnsupported);
}
function bestEffortFsyncDirectorySync(directory, options = {}) {
  if (process.platform === "win32") {
    return;
  }
  try {
    fsyncPathSync(directory, "r");
  } catch (error2) {
    if (isUnsupportedFsyncError(error2)) {
      return;
    }
    if (options.diagnoseOnly) {
      console.warn(`[secure-file] Directory sync failed after publishing to ${directory}:`, error2);
      return;
    }
    throw error2;
  }
}
function rememberHardenedPath(targetPath, isDirectory) {
  const entry = getHardenedPathCacheEntry(targetPath, isDirectory);
  if (entry) {
    hardenedPathsThisProcess.set(targetPath, entry);
  } else {
    hardenedPathsThisProcess.delete(targetPath);
  }
}

// src/shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch.ts
var MAX_LATCHED_HOSTS = 512;
var MAX_FILE_BYTES = 64 * 1024;
var MAX_HOST_KEY_LENGTH = 128;
var configured = null;
function remoteRuntimeE2EEV2HostLatchStore() {
  configured ??= { userDataPath: null, store: createNodeE2EEV2HostLatchStore(null) };
  return configured.store;
}
function createNodeE2EEV2HostLatchStore(filePath) {
  let latched = null;
  const load = () => {
    const current = latched ?? /* @__PURE__ */ new Set();
    for (const key of readLatchedHosts(filePath)) {
      current.add(key);
    }
    latched = current;
    return current;
  };
  return {
    // Why re-read: the other process (desktop or CLI) may have latched the host since.
    hydrate: async () => {
      load();
    },
    // Why never null: the file read is synchronous, so the answer is always known.
    isLatched: (hostPublicKeyB64) => (latched ?? load()).has(hostPublicKeyB64),
    latch: (hostPublicKeyB64) => {
      const current = latched ?? load();
      if (!hostPublicKeyB64 || current.has(hostPublicKeyB64)) {
        return;
      }
      current.add(hostPublicKeyB64);
      persist(filePath, load());
    },
    unlatch: (hostPublicKeyB64) => {
      const current = load();
      if (current.delete(hostPublicKeyB64)) {
        persist(filePath, current);
      }
    }
  };
}
function persist(filePath, hosts) {
  if (!filePath) {
    return;
  }
  try {
    writeSecureJsonFile(filePath, { version: 1, hosts: [...hosts].slice(-MAX_LATCHED_HOSTS) });
  } catch (error2) {
    console.warn("[remote-runtime] Could not save the E2EE v2 host list:", error2);
  }
}
function readLatchedHosts(filePath) {
  if (!filePath || !(0, import_node_fs7.existsSync)(filePath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(
      readNodeFileSyncWithinLimit(filePath, MAX_FILE_BYTES).buffer.toString("utf8")
    );
    const hosts = typeof parsed === "object" && parsed !== null && "hosts" in parsed ? parsed.hosts : null;
    return Array.isArray(hosts) ? hosts.filter(
      (key) => typeof key === "string" && key.length > 0 && key.length <= MAX_HOST_KEY_LENGTH
    ) : [];
  } catch {
    return [];
  }
}

// src/shared/json-stream/json-text-structure-limit.ts
var JsonTextStructureCapacityError = class extends Error {
  constructor(resource, limit) {
    super(
      resource === "structuralTokens" ? `JSON structure exceeds ${limit} tokens` : `JSON nesting exceeds ${limit} levels`
    );
    this.resource = resource;
    this.limit = limit;
    this.name = "JsonTextStructureCapacityError";
  }
  resource;
  limit;
};
function assertJsonTextStructureWithinLimits(content, limits) {
  new JsonTextStructureValidator(limits).consume(content);
}
var JsonTextStructureValidator = class {
  constructor(limits) {
    this.limits = limits;
    assertLimit(limits.structuralTokens);
    assertLimit(limits.nestingDepth);
  }
  limits;
  structuralTokens = 0;
  depth = 0;
  maximumDepth = 0;
  inString = false;
  escaped = false;
  consume(content) {
    let linearString = false;
    for (let index = 0; index < content.length; index += 1) {
      const character = content[index];
      if (this.inString) {
        if (this.escaped) {
          this.escaped = false;
          continue;
        }
        if (!linearString) {
          const quote = content.indexOf('"', index);
          const end = quote === -1 ? content.length : quote;
          let backslashes = 0;
          for (let at = end - 1; at >= index && content[at] === "\\"; at -= 1) {
            backslashes++;
          }
          if (quote === -1) {
            this.escaped = backslashes % 2 !== 0;
            return;
          }
          index = quote;
          if (backslashes % 2 === 0) {
            this.inString = false;
          } else {
            linearString = true;
          }
          continue;
        }
        if (character === "\\") {
          this.escaped = true;
        } else if (character === '"') {
          this.inString = false;
          linearString = false;
        }
        continue;
      }
      if (character === '"') {
        this.inString = true;
        continue;
      }
      if (!isStructuralToken(character)) {
        continue;
      }
      this.structuralTokens++;
      if (this.structuralTokens > this.limits.structuralTokens) {
        throw new JsonTextStructureCapacityError("structuralTokens", this.limits.structuralTokens);
      }
      if (character === "{" || character === "[") {
        this.depth++;
        this.maximumDepth = Math.max(this.maximumDepth, this.depth);
        if (this.depth > this.limits.nestingDepth) {
          throw new JsonTextStructureCapacityError("nestingDepth", this.limits.nestingDepth);
        }
      } else if (character === "}" || character === "]") {
        this.depth = Math.max(0, this.depth - 1);
      }
    }
  }
  usage() {
    return { structuralTokens: this.structuralTokens, nestingDepth: this.maximumDepth };
  }
};
function assertLimit(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("JSON structure limits must be non-negative safe integers");
  }
}
function isStructuralToken(character) {
  return character === "{" || character === "}" || character === "[" || character === "]" || character === "," || character === ":";
}

// src/shared/remote-runtime/requests/remote-runtime-request-frames.ts
var REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 256 * 1024,
  nestingDepth: 64
};
function parseRemoteRuntimeJsonText(content) {
  assertJsonTextStructureWithinLimits(content, REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS);
  return JSON.parse(content);
}
var REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 512 * 1024,
  nestingDepth: 64
};
function remoteRuntimeUnavailableError(message = "Remote Orca runtime closed the connection.") {
  return new RemoteRuntimeClientError("remote_runtime_unavailable", message);
}
var HOST_KEY_MISMATCH_REASON = "host_key_mismatch";
function hostKeyMismatchError() {
  return new RemoteRuntimeClientError(
    "invalid_runtime_response",
    PAIRED_E2EE_HOST_KEY_MISMATCH_MESSAGE,
    {
      pairingStage: "host-identity",
      data: { reason: HOST_KEY_MISMATCH_REASON }
    }
  );
}
function remoteRuntimeReadyError(verdict, details) {
  switch (verdict) {
    case "accepted":
      return null;
    case "host_key_mismatch":
      return hostKeyMismatchError();
    case "invalid":
      return new RemoteRuntimeClientError(
        "invalid_runtime_response",
        "Remote Orca runtime returned an invalid E2EE handshake frame.",
        details
      );
    case "downgrade_refused":
      return new RemoteRuntimeClientError(
        "invalid_runtime_response",
        "Remote Orca runtime attempted an E2EE downgrade.",
        details
      );
    case "unexpected":
      return new RemoteRuntimeClientError(
        "invalid_runtime_response",
        "Remote Orca runtime returned an unexpected E2EE handshake frame.",
        details
      );
  }
}

// src/shared/remote-runtime/remote-runtime-client-framing.ts
var V2_REFUSAL_MEMORY_MS = 30 * 6e4;
var UNSUPPORTED_HELLO_CLOSE_CODE = 4001;
var policies = /* @__PURE__ */ new Map();
var aes256GcmHosts = /* @__PURE__ */ new Set();
function observeRemoteRuntimeHostStatusCapabilities(hostPublicKeyB64, statusResult) {
  if (!hostPublicKeyB64 || !statusResult || typeof statusResult !== "object" || !("runtimeId" in statusResult) || typeof statusResult.runtimeId !== "string" || !("capabilities" in statusResult) || !Array.isArray(statusResult.capabilities)) {
    return;
  }
  if (statusResult.capabilities.includes(E2EE_V2_AES256GCM_RUNTIME_CAPABILITY)) {
    aes256GcmHosts.add(hostPublicKeyB64);
  } else {
    aes256GcmHosts.delete(hostPublicKeyB64);
  }
}
function framingPolicyFor(hostPublicKeyB64, store) {
  const now2 = Date.now();
  const existing = policies.get(hostPublicKeyB64);
  if (existing?.store === store && now2 - existing.createdAt < V2_REFUSAL_MEMORY_MS) {
    return existing.policy;
  }
  const policy = createPairedE2EEFramingPolicy(hostPublicKeyB64, store);
  policies.set(hostPublicKeyB64, { policy, store, createdAt: now2 });
  return policy;
}
function createRemoteRuntimeClientHandshake(hostPublicKeyB64, options = {}) {
  const store = remoteRuntimeE2EEV2HostLatchStore();
  const policy = framingPolicyFor(hostPublicKeyB64, store);
  const latched = store.isLatched(hostPublicKeyB64) === true;
  const framing = options.latchedHostCheck ? "legacy" : latched ? "v2" : options.probeV2 ? policy.framingForNextDial() : "legacy";
  const offeredAes256Gcm = framing === "v2" && aes256GcmHosts.has(hostPublicKeyB64);
  const handshake = createPairedE2EEClientHandshake({
    primitives: NODE_PAIRED_E2EE_PRIMITIVES,
    hostPublicKeyB64,
    framing,
    transport: "direct",
    ...offeredAes256Gcm ? { ciphers: ["aes-256-gcm", "xsalsa20-poly1305"] } : {},
    ...options.latchedHostCheck ? {} : { legacyGate: policy },
    v2TokenCapabilities: true,
    parseJson: parseRemoteRuntimeJsonText,
    serializeJson: serializeRemoteRuntimePayload
  });
  let readyAccepted = false;
  let authShapeRefused = false;
  return {
    ...handshake,
    observeStatusResult: (result) => observeRemoteRuntimeHostStatusCapabilities(hostPublicKeyB64, result),
    acceptReadyText: (frame) => {
      const verdict = handshake.acceptReadyText(frame);
      readyAccepted ||= verdict === "accepted";
      return verdict;
    },
    classifyAuthReply: (plaintext) => {
      const reply = handshake.classifyAuthReply(plaintext);
      if (handshake.framing === "v2" && reply.kind === "authenticated") {
        policy.noteV2Authenticated();
      }
      authShapeRefused ||= reply.kind === "rejected" && reply.errorCode === "bad_auth";
      return reply;
    },
    v2Refusal: (error2) => {
      const helloRefused = !readyAccepted && error2 instanceof RemoteRuntimeClientError && error2.closeCode === UNSUPPORTED_HELLO_CLOSE_CODE;
      if (handshake.framing !== "v2" || !helloRefused && !authShapeRefused) {
        return null;
      }
      if (offeredAes256Gcm && helloRefused) {
        aes256GcmHosts.delete(hostPublicKeyB64);
        return "cipher-fallback";
      }
      if (policy.helloRefusalIsAuthFailure()) {
        return "latched-host";
      }
      policy.noteV2HelloRefused();
      return policy.framingForNextDial() === "legacy" ? "older-host" : null;
    }
  };
}

// src/shared/remote-runtime/remote-runtime-connect-bound.ts
var REMOTE_RUNTIME_CONNECT_TIMEOUT_MS = 12e3;
var WS_HANDSHAKE_TIMEOUT_MESSAGE = "Opening handshake has timed out";
var REMOTE_RUNTIME_CLOSE_TIMEOUT_MS = 1e3;
var REMOTE_RUNTIME_CONNECT_FAILURE_PHRASE = "Could not connect to the remote Orca runtime";
function remoteRuntimeConnectOptions(options, connectTimeoutMs) {
  return {
    perMessageDeflate: false,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the empty default stands in for an absent TOptions; every property it could carry is optional, and the spread below is the only use.
    ...options ?? {},
    // Both ws and net treat zero as unbounded; reject invalid overrides.
    handshakeTimeout: typeof connectTimeoutMs === "number" && Number.isFinite(connectTimeoutMs) && connectTimeoutMs > 0 ? connectTimeoutMs : REMOTE_RUNTIME_CONNECT_TIMEOUT_MS,
    closeTimeout: REMOTE_RUNTIME_CLOSE_TIMEOUT_MS
  };
}
var DISPLAYABLE_ENDPOINT_HOST_RE = /^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i;
function endpointForDisplay(endpoint) {
  try {
    const { protocol, host: host2 } = new URL(endpoint);
    return DISPLAYABLE_ENDPOINT_HOST_RE.test(host2) ? `${protocol}//${host2}` : "the paired endpoint";
  } catch {
    return "the paired endpoint";
  }
}
function isRemoteRuntimeConnectTimeout(error2) {
  return error2 instanceof Error && error2.message === WS_HANDSHAKE_TIMEOUT_MESSAGE;
}
function remoteRuntimeConnectFailureMessage(error2, endpoint) {
  if (!isRemoteRuntimeConnectTimeout(error2)) {
    return `${REMOTE_RUNTIME_CONNECT_FAILURE_PHRASE}.`;
  }
  return `${REMOTE_RUNTIME_CONNECT_FAILURE_PHRASE} at ${endpointForDisplay(endpoint)}: the host did not answer, so anything running on it is unverifiable.`;
}

// src/shared/remote-runtime/pairing/runtime-relay-endpoint.ts
var RELAY_ENDPOINT_PREFIX = "orca-relay:";
var RuntimeRelayReachSchema = lazyZodSchema(
  () => object({
    cellUrl: PAIRING_RELAY_OFFER_FIELDS.cellUrl,
    relayHostId: PAIRING_RELAY_OFFER_FIELDS.relayHostId,
    inviteToken: PAIRING_RELAY_OFFER_FIELDS.inviteToken,
    inviteExpiresAt: number2().int(),
    // Where the client asks for the host's current cell when the one it knows stops answering.
    directorUrl: PAIRING_RELAY_OFFER_FIELDS.directorUrl.optional(),
    assignmentEpoch: PAIRING_RELAY_OFFER_FIELDS.assignmentEpoch.optional()
  })
);
function isRuntimeRelayEndpoint(endpoint) {
  return endpoint.startsWith(RELAY_ENDPOINT_PREFIX);
}
function relayOnlyEndpointRefusal(endpoint) {
  return isRuntimeRelayEndpoint(endpoint) ? new RemoteRuntimeClientError(
    "remote_runtime_unavailable",
    "This server is reached only over Relay, and its Relay link is not open."
  ) : null;
}

// src/shared/remote-runtime/e2ee/node/paired-e2ee-node-compressed-frame.ts
var import_node_zlib = require("node:zlib");
var utf82 = new TextDecoder();
var NODE_COMPRESSED_FRAME_CODEC = {
  // Why sync: frames must reach consumers in arrival order, and a level-1 member inflates in microseconds.
  gunzip: (gzipped, outputLimit) => {
    const bytes = (0, import_node_zlib.gunzipSync)(gzipped, { maxOutputLength: outputLimit });
    return bytes.byteLength === bytes.buffer.byteLength ? bytes : new Uint8Array(bytes);
  },
  decodeUtf8: (bytes) => utf82.decode(bytes)
};

// src/shared/remote-runtime/remote-runtime-sealed-frame.ts
function readSealedFrame(data, isBinary) {
  if (!isBinary) {
    return data.toString();
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}
var SEALED_FRAME_FAILURE_MESSAGES = {
  undecryptable: "Remote Orca runtime returned an undecryptable frame.",
  corrupt_compressed: "Remote Orca runtime returned a corrupt compressed frame.",
  unexpected_binary: "Remote Orca runtime returned an unexpected binary frame."
};
function openSealedFrame(handshake, frame) {
  if (typeof frame === "string") {
    const text2 = handshake.channel.openText(frame);
    return text2 === null ? failed("undecryptable") : { kind: "text", text: text2 };
  }
  const bytes = handshake.channel.openBinary(frame);
  if (!bytes) {
    return failed("undecryptable");
  }
  if (handshake.framing !== "v2") {
    return { kind: "binary", bytes };
  }
  try {
    return inflateCompressedFrame(bytes, NODE_COMPRESSED_FRAME_CODEC) ?? { kind: "binary", bytes };
  } catch {
    return failed("corrupt_compressed");
  }
}
function failed(failure2) {
  return { kind: "failed", failure: failure2 };
}

// src/shared/remote-runtime/requests/remote-runtime-request-websocket.ts
function openRemoteRuntimeWebSocket(connection, callbacks, connectTimeoutMs) {
  const opened = createSocket(connection, connectTimeoutMs);
  if (!opened.ok) {
    return opened;
  }
  const { ws, handshake } = opened;
  let cleanedUp = false;
  const onOpen = () => {
    ws.send(handshake.helloText());
    callbacks.onOpen?.(ws);
  };
  const onError = (error2) => {
    callbacks.onError(
      ws,
      remoteRuntimeUnavailableError(remoteRuntimeConnectFailureMessage(error2, connection.endpoint))
    );
  };
  const onClose = (code, reason) => callbacks.onClose(ws, code, reason);
  const onMessage = (data, isBinary) => {
    callbacks.onFrame(ws, readSealedFrame(data, isBinary));
  };
  const onPong = () => callbacks.onPong?.(ws);
  const onPing = () => callbacks.onPing?.(ws);
  const cleanup = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    ws.off("open", onOpen);
    ws.off("error", onError);
    ws.off("close", onClose);
    ws.off("message", onMessage);
    ws.off("pong", onPong);
    ws.off("ping", onPing);
    if (ws.readyState !== wrapper_default.CLOSED) {
      ws.on("error", ignoreLateSocketError);
    }
  };
  ws.once("open", onOpen);
  ws.on("error", onError);
  ws.on("close", onClose);
  ws.on("message", onMessage);
  ws.on("pong", onPong);
  ws.on("ping", onPing);
  return { ok: true, socket: { ws, handshake, cleanup } };
}
function ignoreLateSocketError() {
}
function createSocket(connection, connectTimeoutMs) {
  const relayOnly = relayOnlyEndpointRefusal(connection.endpoint);
  if (relayOnly) {
    return { ok: false, error: relayOnly };
  }
  let handshake;
  try {
    handshake = createRemoteRuntimeClientHandshake(connection.hostPublicKeyB64);
  } catch (error2) {
    const message = errorMessage(error2);
    return {
      ok: false,
      error: new RemoteRuntimeClientError(
        "invalid_argument",
        `Invalid remote pairing key: ${message}`
      )
    };
  }
  try {
    return {
      ok: true,
      // Why: no runtime frame exceeds this, so a larger one is a broken peer, not a payload to buffer.
      ws: new wrapper_default(
        connection.endpoint,
        remoteRuntimeConnectOptions(
          { maxPayload: REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES },
          connectTimeoutMs
        )
      ),
      handshake
    };
  } catch (error2) {
    const message = errorMessage(error2);
    return {
      ok: false,
      error: new RemoteRuntimeClientError("invalid_argument", `Invalid remote endpoint: ${message}`)
    };
  }
}

// src/shared/remote-runtime/remote-runtime-socket-close.ts
function closeRemoteRuntimeSocket(socket2) {
  try {
    socket2?.close();
  } catch {
  }
}

// src/shared/remote-runtime/remote-runtime-socket-liveness.ts
var REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS = 1e4;
var REMOTE_RUNTIME_SOCKET_LIVENESS_TIMEOUT_MS = 25e3;
var REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS = 8e3;
var REMOTE_RUNTIME_SOCKET_RESUME_PROBE_RECENT_ACTIVITY_MS = 3e3;
var activeMonitors = /* @__PURE__ */ new Set();
function startRemoteRuntimeSocketLiveness(args) {
  const now2 = args.now ?? Date.now;
  const pingIntervalMs = args.options?.pingIntervalMs ?? REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS;
  const livenessTimeoutMs = args.options?.livenessTimeoutMs ?? REMOTE_RUNTIME_SOCKET_LIVENESS_TIMEOUT_MS;
  let lastTickAt = now2();
  let probeSentAt = null;
  let activitySinceResumeProbe = false;
  let lastActivityAt = null;
  let unansweredPingAt = null;
  let resumeProbeTimer = null;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) {
      return;
    }
    const tickAt = now2();
    const tickElapsedMs = tickAt - lastTickAt;
    lastTickAt = tickAt;
    if (tickElapsedMs < 0 || tickElapsedMs > pingIntervalMs * 1.5) {
      probeSentAt = tickAt;
      unansweredPingAt = null;
      tryPing();
      return;
    }
    if (probeSentAt !== null && tickAt - probeSentAt > livenessTimeoutMs) {
      stop();
      args.onDead("keepalive_timeout");
      return;
    }
    if (probeSentAt === null) {
      probeSentAt = tickAt;
      tryPing();
    }
  }, pingIntervalMs);
  const unrefable = timer;
  if (typeof unrefable.unref === "function") {
    unrefable.unref();
  }
  function stop() {
    if (stopped) {
      return;
    }
    stopped = true;
    clearInterval(timer);
    if (resumeProbeTimer !== null) {
      clearTimeout(resumeProbeTimer);
      resumeProbeTimer = null;
    }
    activeMonitors.delete(monitor);
  }
  function probeNow(deadlineMs = REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS) {
    if (stopped || resumeProbeTimer !== null) {
      return;
    }
    const probedAt = now2();
    const sinceActivityMs = lastActivityAt === null ? null : probedAt - lastActivityAt;
    if (sinceActivityMs !== null && sinceActivityMs >= 0 && sinceActivityMs < REMOTE_RUNTIME_SOCKET_RESUME_PROBE_RECENT_ACTIVITY_MS) {
      return;
    }
    activitySinceResumeProbe = false;
    unansweredPingAt = null;
    if (!tryPing()) {
      return;
    }
    probeSentAt = probedAt;
    const deathDelayMs = Math.max(livenessTimeoutMs - deadlineMs, deadlineMs);
    armResumeProbeTimer(probedAt, deadlineMs, deadlineMs, () => {
      tryPing();
      armResumeProbeTimer(now2(), deathDelayMs, deadlineMs, () => {
        stop();
        args.onDead("wake_probe_timeout");
      });
    });
  }
  function armResumeProbeTimer(armedAt, delayMs, probeDeadlineMs, onSilent) {
    resumeProbeTimer = setTimeout(() => {
      resumeProbeTimer = null;
      if (stopped || activitySinceResumeProbe) {
        return;
      }
      const elapsedMs = now2() - armedAt;
      if (elapsedMs < 0 || elapsedMs > delayMs * 1.5) {
        probeNow(probeDeadlineMs);
        return;
      }
      onSilent();
    }, delayMs);
    const timer2 = resumeProbeTimer;
    if (typeof timer2 === "object" && timer2 !== null && "unref" in timer2 && typeof timer2.unref === "function") {
      timer2.unref();
    }
  }
  function tryPing() {
    try {
      const sent = args.ping();
      if (sent && unansweredPingAt === null) {
        unansweredPingAt = now2();
      }
      return sent;
    } catch {
      return true;
    }
  }
  function noteActivity() {
    probeSentAt = null;
    activitySinceResumeProbe = true;
    lastActivityAt = now2();
  }
  const monitor = {
    noteActivity,
    notePong: () => {
      noteActivity();
      const rttMs = unansweredPingAt === null ? null : now2() - unansweredPingAt;
      unansweredPingAt = null;
      if (rttMs !== null && rttMs >= 0) {
        args.onRoundTrip?.(rttMs);
      }
    },
    probeNow,
    stop
  };
  activeMonitors.add(monitor);
  return monitor;
}

// src/shared/network/websocket/ws-outbound-priority-lanes.ts
var LANE_COMPACTION_HEAD_THRESHOLD = 64;
function createWsOutboundPriorityLanes() {
  const high = { entries: [], head: 0, count: 0, turn: 0 };
  const normal = { entries: [], head: 0, count: 0, turn: 0 };
  const laneFor = (priority) => priority === "high" ? high : normal;
  const advanceHead = (lane) => {
    while (lane.head < lane.entries.length && !lane.entries[lane.head]?.retained) {
      lane.head += 1;
    }
  };
  const resetLane = (lane) => {
    lane.entries.length = 0;
    lane.head = 0;
    lane.count = 0;
    lane.turn = 0;
  };
  const compactLane = (lane) => {
    advanceHead(lane);
    if (lane.count === 0) {
      resetLane(lane);
    } else if (lane.head >= LANE_COMPACTION_HEAD_THRESHOLD) {
      lane.entries.splice(0, lane.head);
      lane.head = 0;
    }
  };
  const activeLane = () => {
    if (high.count > 0) {
      advanceHead(high);
      if (high.head < high.entries.length) {
        return high;
      }
    }
    if (normal.count > 0) {
      advanceHead(normal);
      if (normal.head < normal.entries.length) {
        return normal;
      }
    }
    return null;
  };
  const dropLane = (lane) => {
    while (lane.head < lane.entries.length) {
      const entry = lane.entries[lane.head++];
      if (entry?.retained) {
        entry.retained = false;
        entry.frame = null;
        entry.releaseQueuedBytes();
      }
    }
    resetLane(lane);
  };
  const insert = (lane, entry) => {
    const { entries, head } = lane;
    const own2 = entries.findLast((other) => other && other.sender === entry.sender);
    entry.turn = Math.max(lane.turn, own2 ? own2.turn + own2.bytes : 0);
    let at = entries.length;
    while (at > head + 1 && (entries[at - 1]?.turn ?? entry.turn) > entry.turn) {
      at -= 1;
    }
    entries.splice(at, 0, entry);
  };
  return {
    highCount: () => high.count,
    storageSlots: () => high.entries.length + normal.entries.length,
    push(entry) {
      const lane = laneFor(entry.priority);
      insert(lane, entry);
      lane.count += 1;
    },
    popNextIf(predicate) {
      const lane = activeLane();
      if (!lane) {
        return null;
      }
      const entry = lane.entries[lane.head];
      if (!entry || !predicate(entry)) {
        return null;
      }
      lane.turn = entry.turn;
      lane.entries[lane.head++] = void 0;
      lane.count -= 1;
      compactLane(lane);
      return entry;
    },
    removeCanceled(entry) {
      const lane = laneFor(entry.priority);
      lane.count -= 1;
      const index = lane.entries.indexOf(entry, lane.head);
      if (index !== -1) {
        lane.entries[index] = void 0;
      }
      compactLane(lane);
    },
    dropAll() {
      dropLane(high);
      dropLane(normal);
    },
    resetAll() {
      resetLane(high);
      resetLane(normal);
    }
  };
}

// src/shared/network/websocket/ws-outbound-backpressure-queue.ts
var DEFAULT_SOFT_CAP_BYTES = 8 * 1024 * 1024;
var DEFAULT_MAX_QUEUED_BYTES = 64 * 1024 * 1024;
var DEFAULT_MAX_QUEUED_FRAMES = 4096;
var DEFAULT_DRAIN_POLL_MS = 25;
function createWsOutboundBackpressureQueue(options) {
  const softCapBytes = options.softCapBytes ?? DEFAULT_SOFT_CAP_BYTES;
  const maxQueuedBytes = options.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
  const maxFrameBytes = options.maxFrameBytes ?? maxQueuedBytes;
  const maxQueuedFrames = options.maxQueuedFrames ?? DEFAULT_MAX_QUEUED_FRAMES;
  const drainPollMs = options.drainPollMs ?? DEFAULT_DRAIN_POLL_MS;
  const configuredDrainFramesPerTurn = options.maxDrainFramesPerTurn;
  const maxDrainFramesPerTurn = typeof configuredDrainFramesPerTurn === "number" && Number.isSafeInteger(configuredDrainFramesPerTurn) && configuredDrainFramesPerTurn > 0 ? configuredDrainFramesPerTurn : Number.POSITIVE_INFINITY;
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((timer2) => clearTimeout(timer2));
  const bufferedAmount = (priority) => {
    const value = options.getBufferedAmount(priority);
    return Number.isFinite(value) ? value : 0;
  };
  const lanes = createWsOutboundPriorityLanes();
  let queued = 0;
  let queuedFrames = 0;
  let timer = null;
  let overflowed = false;
  let disposed = false;
  const stopTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };
  const dropBacklog = () => {
    lanes.dropAll();
    queued = 0;
    queuedFrames = 0;
    stopTimer();
  };
  const failOverflow = (cap) => {
    if (disposed || overflowed) {
      return;
    }
    overflowed = true;
    const evidence = {
      cap,
      queuedBytes: queued,
      queuedFrames,
      maxQueuedBytes,
      maxQueuedFrames,
      maxFrameBytes
    };
    dropBacklog();
    options.onOverflow(evidence);
  };
  const sendFrame = (frame, priority) => {
    try {
      options.send(frame, priority);
      return true;
    } catch {
      failOverflow("sendFailed");
      return false;
    }
  };
  const releaseEntry = (entry) => {
    if (!entry.retained) {
      return false;
    }
    entry.retained = false;
    entry.frame = null;
    queued -= entry.bytes;
    queuedFrames -= 1;
    entry.releaseQueuedBytes();
    return true;
  };
  const cancelEntry = (entry) => {
    if (!releaseEntry(entry)) {
      return false;
    }
    lanes.removeCanceled(entry);
    if (queuedFrames === 0) {
      lanes.resetAll();
      stopTimer();
    }
    return true;
  };
  const drain = () => {
    timer = null;
    if (disposed || overflowed) {
      return;
    }
    if (!options.isWritable()) {
      dropBacklog();
      return;
    }
    let drainedFrames = 0;
    while (!disposed && !overflowed && queuedFrames > 0 && drainedFrames < maxDrainFramesPerTurn) {
      if (bufferedAmount(lanes.highCount() > 0 ? "high" : "normal") > softCapBytes) {
        break;
      }
      const entry = lanes.popNextIf((next) => options.canSend?.(next.bytes, true) ?? true);
      if (!entry) {
        break;
      }
      const frame = entry.frame;
      releaseEntry(entry);
      if (!sendFrame(frame, entry.priority)) {
        return;
      }
      drainedFrames += 1;
    }
    if (disposed || overflowed) {
      return;
    }
    if (queuedFrames > 0) {
      const nextDrainDelay = drainedFrames >= maxDrainFramesPerTurn ? 0 : drainPollMs;
      timer = setTimer(drain, nextDrainDelay);
    } else {
      lanes.resetAll();
      stopTimer();
    }
  };
  const isIdle = (bytes) => queuedFrames === 0 && options.isWritable() && bufferedAmount("normal") <= softCapBytes && (options.canSend?.(bytes, false) ?? true);
  const canSendHighImmediately = (bytes) => lanes.highCount() === 0 && options.isWritable() && bufferedAmount("high") <= softCapBytes && (options.canSend?.(bytes, false) ?? true);
  const enqueueCancelable = (frame, enqueueOptions) => {
    if (disposed || overflowed) {
      return { accepted: false, queued: false, cancel: () => false };
    }
    const bytes = options.byteLengthOf(frame);
    if (!Number.isFinite(bytes) || bytes < 0 || bytes > maxFrameBytes) {
      failOverflow("maxFrameBytes");
      return { accepted: false, queued: false, cancel: () => false };
    }
    const priority = enqueueOptions?.priority ?? "normal";
    if (priority === "high" ? canSendHighImmediately(bytes) : isIdle(bytes)) {
      return {
        accepted: sendFrame(frame, priority),
        attempted: true,
        queued: false,
        cancel: () => false
      };
    }
    const queuedBytesClaim = options.claimQueuedBytes?.(bytes);
    if (options.claimQueuedBytes && !queuedBytesClaim) {
      failOverflow("claimQueuedBytes");
      return { accepted: false, queued: false, cancel: () => false };
    }
    const entry = {
      frame,
      bytes,
      releaseQueuedBytes: () => {
        queuedBytesClaim?.();
        enqueueOptions?.onReleased?.();
      },
      retained: true,
      priority,
      sender: enqueueOptions?.sender
    };
    lanes.push(entry);
    queued += bytes;
    queuedFrames += 1;
    if (queued > maxQueuedBytes || queuedFrames > maxQueuedFrames) {
      failOverflow(queued > maxQueuedBytes ? "maxQueuedBytes" : "maxQueuedFrames");
      return { accepted: false, queued: false, cancel: () => false };
    }
    if (timer === null) {
      timer = setTimer(drain, drainPollMs);
    }
    return {
      accepted: true,
      queued: true,
      cancel: () => cancelEntry(entry)
    };
  };
  return {
    enqueue(frame, enqueueOptions) {
      return enqueueCancelable(frame, enqueueOptions).accepted;
    },
    enqueueCancelable,
    isIdle,
    queuedBytes: () => queued,
    evidence: () => ({
      queuedBytes: queued,
      queuedFrames,
      storageSlots: lanes.storageSlots()
    }),
    dispose() {
      disposed = true;
      dropBacklog();
    }
  };
}

// src/shared/remote-runtime/requests/remote-runtime-subscription-outbound.ts
var SUBSCRIPTION_REQUEST_SOFT_CAP_BYTES = 1024 * 1024;
var SUBSCRIPTION_REQUEST_MAX_QUEUED_BYTES = 16 * 1024 * 1024;
var SUBSCRIPTION_REQUEST_MAX_QUEUED_FRAMES = 64;
var RemoteRuntimeSubscriptionOutbound = class {
  constructor(options) {
    this.options = options;
  }
  options;
  socketMemory = null;
  socketMemoryCloseSource = null;
  binaryQueue = null;
  requestQueue = null;
  get hasRetainedCloseSource() {
    return this.socketMemoryCloseSource !== null;
  }
  enqueueBinary(socket2, frame) {
    return this.ensureBinaryQueue(socket2)?.enqueue(frame) ?? false;
  }
  enqueueRequest(socket2, frame) {
    const result = this.ensureRequestQueue(socket2)?.enqueueCancelable(frame);
    return !!(result?.accepted || result?.attempted);
  }
  releaseQueues() {
    this.binaryQueue?.dispose();
    this.binaryQueue = null;
    this.requestQueue?.dispose();
    this.requestQueue = null;
  }
  releaseSocketMemory() {
    this.socketMemory?.release();
    this.socketMemory = null;
    this.socketMemoryCloseSource = null;
  }
  // Why not release on detach: queued bytes stay charged until the socket really closes.
  retainSocketMemoryUntilClose(socket2) {
    if (socket2.readyState === wrapper_default.CLOSED) {
      this.releaseSocketMemory();
      return;
    }
    if (this.socketMemoryCloseSource === socket2) {
      return;
    }
    this.socketMemoryCloseSource = socket2;
    socket2.once("close", () => this.releaseSocketMemory());
  }
  releaseOrRetainSocketMemory(socket2) {
    if (socket2) {
      this.retainSocketMemoryUntilClose(socket2);
    } else if (!this.hasRetainedCloseSource) {
      this.releaseSocketMemory();
    }
  }
  ensureSocketMemory(socket2) {
    const memoryBudget = this.options.memoryBudget;
    if (!memoryBudget || this.socketMemory) {
      return true;
    }
    this.socketMemory = memoryBudget.registerBufferedAmount(() => socket2.bufferedAmount);
    if (this.socketMemory) {
      return true;
    }
    this.options.fail(
      new RemoteRuntimeClientError(
        "remote_runtime_unavailable",
        "Remote Orca runtime outbound memory admission failed; reconnecting."
      )
    );
    return false;
  }
  memoryAdmission() {
    const memoryBudget = this.options.memoryBudget;
    return {
      canSend: (bytes, alreadyRetained) => this.socketMemory?.canSend(bytes, alreadyRetained) ?? true,
      ...memoryBudget ? { claimQueuedBytes: (bytes) => memoryBudget.claimQueuedBytes(bytes) } : {}
    };
  }
  ensureBinaryQueue(socket2) {
    if (!this.binaryQueue) {
      if (!this.ensureSocketMemory(socket2)) {
        return null;
      }
      this.binaryQueue = createWsOutboundBackpressureQueue({
        send: (frame) => socket2.send(frame, { binary: true }),
        byteLengthOf: (frame) => frame.byteLength,
        getBufferedAmount: () => socket2.bufferedAmount,
        isWritable: () => socket2.readyState === wrapper_default.OPEN,
        onOverflow: () => this.options.fail(
          new RemoteRuntimeClientError(
            "remote_runtime_unavailable",
            "Remote Orca runtime send buffer overflow; reconnecting."
          )
        ),
        ...this.options.binaryQueue,
        ...this.memoryAdmission()
      });
    }
    return this.binaryQueue;
  }
  ensureRequestQueue(socket2) {
    if (!this.requestQueue) {
      if (!this.ensureSocketMemory(socket2)) {
        return null;
      }
      this.requestQueue = createWsOutboundBackpressureQueue({
        send: (frame) => socket2.send(frame),
        byteLengthOf: (frame) => Buffer.byteLength(frame),
        getBufferedAmount: () => socket2.bufferedAmount,
        isWritable: () => socket2.readyState === wrapper_default.OPEN,
        onOverflow: () => this.options.fail(
          new RemoteRuntimeClientError(
            "remote_runtime_unavailable",
            "Remote runtime subscription request buffer overflow; reconnecting."
          )
        ),
        softCapBytes: SUBSCRIPTION_REQUEST_SOFT_CAP_BYTES,
        maxQueuedBytes: SUBSCRIPTION_REQUEST_MAX_QUEUED_BYTES,
        maxQueuedFrames: SUBSCRIPTION_REQUEST_MAX_QUEUED_FRAMES,
        ...this.memoryAdmission()
      });
    }
    return this.requestQueue;
  }
};

// src/shared/remote-runtime/remote-runtime-passthrough-socket.ts
function openRemoteRuntimePassthroughSocket(connection, clientCapabilities, callbacks, options) {
  return new Promise((resolve, reject) => {
    let state = "awaiting_ready";
    const opened = openRemoteRuntimeWebSocket(connection, {
      onFrame: (_ws, frame) => typeof frame === "string" ? onTextFrame(frame) : onBinaryFrame(frame),
      onError: (_ws, error2) => end(error2),
      onClose: (_ws, code, reason) => end(
        new RemoteRuntimeClientError(
          "remote_runtime_unavailable",
          formatRemoteRuntimeCloseMessage(code, reason)
        )
      ),
      onPong: () => liveness.noteActivity(),
      onPing: () => liveness.noteActivity()
    });
    if (!opened.ok) {
      reject(opened.error);
      return;
    }
    const { ws, handshake, cleanup } = opened.socket;
    const outbound = new RemoteRuntimeSubscriptionOutbound({ fail: (error2) => end(error2) });
    const timeout = setTimeout(
      () => end(
        new RemoteRuntimeClientError(
          "runtime_timeout",
          "Timed out connecting to the remote Orca runtime."
        )
      ),
      options.timeoutMs
    );
    const liveness = startRemoteRuntimeSocketLiveness({
      ping: () => {
        if (ws.readyState !== wrapper_default.OPEN) {
          return false;
        }
        ws.ping();
        return true;
      },
      onDead: () => end(
        new RemoteRuntimeClientError(
          "remote_runtime_unavailable",
          "Remote Orca runtime stopped responding; the connection was reset."
        )
      ),
      options
    });
    function end(error2) {
      if (state === "ended") {
        return;
      }
      const wasReady = state === "ready";
      state = "ended";
      clearTimeout(timeout);
      liveness.stop();
      outbound.releaseQueues();
      outbound.retainSocketMemoryUntilClose(ws);
      cleanup();
      closeRemoteRuntimeSocket(ws);
      if (!wasReady) {
        reject(error2 ?? new RemoteRuntimeClientError("remote_runtime_unavailable", "Closed."));
      } else if (error2) {
        callbacks.onClose(error2);
      }
    }
    function protocolError(message) {
      return new RemoteRuntimeClientError("invalid_runtime_response", message);
    }
    function onBinaryFrame(frame) {
      liveness.noteActivity();
      if (state !== "ready") {
        end(protocolError("Remote Orca runtime returned an unreadable binary frame."));
        return;
      }
      const opened2 = openSealedFrame(handshake, frame);
      if (opened2.kind === "failed") {
        end(protocolError(SEALED_FRAME_FAILURE_MESSAGES[opened2.failure]));
        return;
      }
      if (opened2.kind === "text") {
        callbacks.onText(opened2.text);
        return;
      }
      callbacks.onBinary(opened2.bytes);
    }
    function onTextFrame(frame) {
      liveness.noteActivity();
      if (state === "awaiting_ready") {
        const error2 = remoteRuntimeReadyError(handshake.acceptReadyText(frame));
        if (error2) {
          end(error2);
          return;
        }
        state = "awaiting_authenticated";
        void sendRemoteRuntimeTokenAuth({
          handshake,
          credential: pairedRuntimeTokenCredential(connection),
          clientCapabilities,
          stillAwaiting: () => state === "awaiting_authenticated",
          send: (authFrame) => ws.send(authFrame),
          fail: (error3) => end(
            error3 instanceof RemoteRuntimeClientError ? error3 : new RemoteRuntimeClientError("invalid_argument", String(error3))
          )
        });
        return;
      }
      const plaintext = handshake.channel.openText(frame);
      if (plaintext === null) {
        end(protocolError("Remote Orca runtime returned an undecryptable frame."));
        return;
      }
      if (state === "ready") {
        callbacks.onText(plaintext);
        return;
      }
      const authenticated = handshake.classifyAuthReply(plaintext);
      if (authenticated.kind !== "authenticated") {
        end(
          authenticated.kind === "rejected" && authenticated.errorCode === "unauthorized" ? new RemoteRuntimeClientError(
            "unauthorized",
            "Remote Orca runtime rejected the pairing token."
          ) : protocolError("Remote Orca runtime returned an invalid E2EE auth frame.")
        );
        return;
      }
      state = "ready";
      clearTimeout(timeout);
      resolve({
        send: (plaintext2) => state === "ready" && ws.readyState === wrapper_default.OPEN ? outbound.enqueueRequest(ws, handshake.channel.sealText(plaintext2)) : false,
        sendBinary: (bytes) => {
          if (state !== "ready" || ws.readyState !== wrapper_default.OPEN || !isRemoteRuntimeBinaryFrameWithinLimit(bytes)) {
            return false;
          }
          const sealed = handshake.channel.sealBinary(bytes);
          return outbound.enqueueBinary(
            ws,
            Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength)
          );
        },
        close: () => end(null)
      });
    }
  });
}

// src/shared/terminal/stream/terminal-stream-protocol.ts
var TERMINAL_STREAM_KIND = 116;
var TERMINAL_STREAM_VERSION = 1;
var HEADER_BYTES = 16;
var TERMINAL_STREAM_JSON_MAX_BYTES = 8 * 1024 * 1024;
var TERMINAL_STREAM_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 256 * 1024,
  nestingDepth: 32
};
function decodeTerminalStreamFrame(bytes) {
  if (bytes.length < HEADER_BYTES) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== TERMINAL_STREAM_KIND || view.getUint8(1) !== TERMINAL_STREAM_VERSION) {
    return null;
  }
  const opcode = view.getUint8(2);
  if (!isTerminalStreamOpcode(opcode)) {
    return null;
  }
  const flags = view.getUint8(3);
  const high = view.getUint32(8, true);
  const low = view.getUint32(12, true);
  return {
    opcode,
    streamId: view.getUint32(4, true),
    seq: high * 4294967296 + low,
    ...flags !== 0 ? { flags } : {},
    // Why a view: each message is a fresh buffer, and only the header is ever rewritten in place.
    payload: bytes.subarray(HEADER_BYTES)
  };
}
var TEXT_ENCODER3 = new TextEncoder();
var TEXT_DECODER3 = new TextDecoder();
function decodeTerminalStreamJson(payload) {
  if (payload.byteLength > TERMINAL_STREAM_JSON_MAX_BYTES) {
    return null;
  }
  try {
    const content = TEXT_DECODER3.decode(payload);
    assertJsonTextStructureWithinLimits(content, TERMINAL_STREAM_JSON_STRUCTURE_LIMITS);
    return JSON.parse(content);
  } catch {
    return null;
  }
}
function decodeTerminalStreamText(payload) {
  return TEXT_DECODER3.decode(payload);
}
function isTerminalStreamOpcode(value) {
  return value === 1 /* Output */ || value === 2 /* SnapshotStart */ || value === 3 /* SnapshotChunk */ || value === 4 /* SnapshotEnd */ || value === 5 /* Resized */ || value === 6 /* Error */ || value === 7 /* Input */ || value === 8 /* Resize */ || value === 9 /* Subscribe */ || value === 10 /* Unsubscribe */ || value === 11 /* SnapshotRequest */ || value === 12 /* Metadata */ || value === 13 /* Ack */ || value === 14 /* ClaimViewport */ || value === 15 /* OutputSpan */ || value === 16 /* SetOutputPaused */ || value === 17 /* WriteUnavailable */ || value === 18 /* InputAck */ || value === 19 /* PausedOutputDropped */ || value === 20 /* SetOutputCadence */;
}

// ../../../../../../../tmp/tmp.GtLNV5ABq3/phone.ts
var now = () => Math.round(performance.now());
var decoder = new TextDecoder("utf-8", { ignoreBOM: true });
var pairing;
var host;
var handle;
var socket = null;
var term;
var size = { cols: 48, rows: 40 };
var nextId = 0;
var waits = /* @__PURE__ */ new Map();
var snaps = /* @__PURE__ */ new Map();
var resumeState = new TerminalResumeState();
var marks = /* @__PURE__ */ new Map();
var ack;
var resume;
var subId = "";
var gone = false;
var initialized = false;
var snapStream;
var streamId;
var still = false;
var page = [];
var pageBusy = false;
var c = {};
var reset = () => Object.assign(c, { on: true, snapshots: 0, scrollbacks: 0, resized: 0, resumed: 0, data: 0, units: 0, pause: 0, last: 0, near: 0, nearRepeats: 0, nearMissing: 0, textRepeats: 0, textMissing: 0, textChanged: 0, log: [], bad: [], ended: 0, firstBehind: 0, recoveries: 0, blocksWithPosition: 0, blocksWithout: 0, faultsAfter: [] });
reset();
var note = (...a) => {
  c.log.push([now(), ...a]);
  if (c.log.length > 4e3) c.log.splice(0, 1e3);
};
var rowsOf = () => {
  const b = term.buffer.active, r = [];
  for (let i = 0; i < b.length; i++) r.push(b.getLine(i).translateToString(true));
  return r;
};
var part = "";
var prev = null;
var whole = false;
var cut = () => {
  part = "";
  prev = null;
  whole = false;
};
var text = (d) => {
  const l = (part + d).split("\n");
  part = l.pop();
  for (const raw of l) {
    const t = raw.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").replace(/\r/g, "");
    if (!whole) {
      whole = true;
      prev = null;
      continue;
    }
    if (!/^\d+$/.test(t)) {
      if (prev !== null && prev !== 1e6) {
        c.textChanged++;
        c.faultsAfter.push(pic.kind);
        c.bad.push(["text changed", prev, t.slice(0, 80)]);
      }
      prev = null;
      continue;
    }
    if (prev !== null && +t !== prev + 1 && !(prev === 1e6)) {
      c[+t <= prev ? "textRepeats" : "textMissing"]++;
      c.faultsAfter.push(pic.kind);
      c.bad.push(["text", prev, +t]);
    }
    prev = +t;
  }
};
var jointAfter = "none";
var joint = () => {
  const b = term.buffer.active, end = b.baseY + b.cursorY, r = [];
  for (let i = Math.max(0, end - 300); i < end; i++) r.push(b.getLine(i).translateToString(true));
  c.near++;
  const after = jointAfter;
  const n = (i) => /^\d+$/.test(r[i] ?? "") ? +r[i] : null;
  for (let i = 1; i < r.length; i++) {
    if (n(i - 1) === null || n(i) === null || n(i) === n(i - 1) + 1 || n(i) === 1) continue;
    c[n(i) <= n(i - 1) ? "nearRepeats" : "nearMissing"]++;
    c.bad.push(["joint", r.slice(Math.max(0, i - 2), i + 3), after]);
    c.faultsAfter.push(after);
    return;
  }
};
var joints = 0;
var pic = { kind: "none", seq: null };
var blocks = 0;
var place = (seq, length) => {
  if (!(seq > 1e6)) {
    c.blocksWithout++;
    return;
  }
  c.blocksWithPosition++;
  const from = seq - length;
  if (pic.kind === "first" && typeof pic.seq === "number" && from < pic.seq) {
    c.firstBehind++;
    note("behind the first picture", from, seq, pic.seq);
  }
  if (blocks++ < 6) note("block", from, seq);
};
function pump() {
  if (still || pageBusy || !page.length) return;
  const w = page.shift();
  pageBusy = true;
  const t = term;
  t.write(w.data, () => {
    pageBusy = false;
    if (t === term && w.joint) {
      jointAfter = w.after ?? "none";
      joint();
    }
    w.settle?.();
    pump();
  });
}
var init = (cols, rows, data) => {
  for (const w of page) w.settle?.();
  page = [];
  pageBusy = false;
  term = new import_headless.Terminal({ cols, rows, scrollback: 5e3, allowProposedApi: true });
  page.push({ data, settle: null, joint: false });
  joints = 3;
  cut();
  pump();
};
var web = {
  writeWithParseAck: (data, settle2) => {
    page.push({ data, settle: settle2, joint: joints > 0, after: pic.kind });
    if (joints > 0) joints--;
    pump();
  },
  write: (data) => {
    page.push({ data, settle: null, joint: joints > 0, after: pic.kind });
    if (joints > 0) joints--;
    pump();
  }
};
function request(method, params, ms = 15e3) {
  const id = `p${++nextId}`;
  return new Promise((ok, no) => {
    const t = setTimeout(() => {
      waits.delete(id);
      no(new Error(`${method}: no reply`));
    }, ms);
    waits.set(id, (r) => {
      clearTimeout(t);
      waits.delete(id);
      r.ok ? ok(r) : no(new Error(`${method}: ${r.error?.code} ${r.error?.message}`));
    });
    if (!socket) return no(new Error("not connected"));
    socket.send(JSON.stringify({ id, deviceToken: pairing.deviceToken, method, params, executionHost: host }));
  });
}
function event(d) {
  if (d.type === "end" || d.type === "error") {
    note(d.type, d.message ?? null);
    resume.ended(d.type);
    c.ended++;
    gone = true;
    return;
  }
  if (d.type === "subscribed") {
    acceptTerminalLayoutSeq(marks, handle, d);
    ack.start(d);
    streamId = d.streamId;
    note("subscribed", d.streamId, Boolean(d.outputAck), Boolean(d.resumed));
    if (resume.subscribed(d)) {
      pic = { kind: "resumed", seq: null };
      blocks = 0;
      c.resumed++;
      initialized = true;
      snapStream = d.streamId;
    }
    return;
  }
  if (!acceptTerminalLayoutSeq(marks, handle, d)) return;
  if (d.type === "scrollback") {
    if (d.streamId === snapStream && initialized) return;
    c.scrollbacks++;
    pic = { kind: "first", seq: d.seq ?? null };
    blocks = 0;
    note("scrollback", d.seq ?? null, d.serialized?.length);
    init(d.cols ?? size.cols, d.rows ?? size.rows, d.serialized ?? "");
    initialized = true;
    snapStream = d.streamId;
    resume.snapshotApplied(d.streamId);
  } else if (d.type === "data") {
    const t = now();
    place(d.outputSeq ?? 0, d.chunk.length);
    if (c.last && c.data > 1) c.pause = Math.max(c.pause, t - c.last);
    c.last = t;
    c.data++;
    c.units += d.chunk.length;
    text(d.chunk);
    resume.output(d, true);
    const settle2 = ack.owe(d);
    settle2 ? web.writeWithParseAck(d.chunk, settle2) : web.write(d.chunk);
  } else if (d.type === "resized") {
    note("resized", d.reason ?? null, d.cols, d.rows, d.serialized?.length ?? null);
    if (typeof d.serialized === "string") {
      pic = { kind: /output-credit-overflow/.test(d.reason ?? "") ? "recovery" : "other", seq: null };
      blocks = 0;
      if (pic.kind === "recovery") c.recoveries++;
      if (/overflow/.test(d.reason ?? "")) c.snapshots++;
      else c.resized++;
      resume.invalidate();
      init(d.cols, d.rows, d.serialized);
    } else term.resize(d.cols, d.rows);
  }
}
var ops = {
  async pair(offer, executionHost) {
    pairing = decodePairingOffer(offer);
    host = executionHost;
    if (pairing.scope !== "mobile") throw new Error(`scope ${pairing.scope}`);
    await ops.open();
    return pairing.scope;
  },
  async open() {
    socket = await openRemoteRuntimePassthroughSocket(pairedRuntimeConnectionFromOffer(pairing), MOBILE_RUNTIME_CLIENT_CAPABILITIES, {
      onText: (t) => {
        const m = JSON.parse(t);
        if (m.id === subId) {
          if (!m.ok) {
            note("refused", m.error?.code, m.error?.message);
            gone = true;
          } else event(m.result ?? {});
          return;
        }
        waits.get(m.id)?.(m);
      },
      onBinary: (b) => {
        const f = decodeTerminalStreamFrame(b);
        if (!f) {
          note("unreadable");
          c.textChanged++;
          return;
        }
        const id = f.streamId;
        if (f.opcode === 1 /* Output */) event({ type: "data", streamId: id, chunk: decoder.decode(f.payload), outputSeq: f.seq });
        else if (f.opcode === 2 /* SnapshotStart */) snaps.set(id, { meta: decodeTerminalStreamJson(f.payload), chunks: [] });
        else if (f.opcode === 3 /* SnapshotChunk */) snaps.get(id)?.chunks.push(decodeTerminalStreamText(f.payload));
        else if (f.opcode === 4 /* SnapshotEnd */) {
          const s = snaps.get(id);
          if (s) {
            snaps.delete(id);
            event({ ...s.meta, type: s.meta.kind === "resized" ? "resized" : "scrollback", streamId: id, serialized: s.chunks.join("") });
          }
        } else if (f.opcode === 5 /* Resized */) event({ ...decodeTerminalStreamJson(f.payload), type: "resized", streamId: id });
        else note("frame", f.opcode);
      },
      onClose: (e) => {
        note("socket closed", e.message);
        socket = null;
        gone = true;
      }
    }, { timeoutMs: 15e3 });
  },
  async list() {
    return (await request("terminal.list", {})).result.terminals;
  },
  async subscribe(h) {
    if (h) handle = h;
    gone = false;
    ack = createTerminalOutputAck({ client: { sendRequest: (m, p) => request(m, p) }, capabilities: { terminalBinaryStream: 1 }, terminal: web, isCurrent: () => !gone });
    resume = createTerminalStreamResumeCursor(resumeState, handle, true);
    const before = c.scrollbacks + c.resumed;
    subId = `s${++nextId}`;
    socket.send(JSON.stringify({ id: subId, deviceToken: pairing.deviceToken, method: "terminal.subscribe", params: { terminal: handle, client: { id: pairing.deviceToken, type: "mobile" }, viewport: size, intent: "user", capabilities: ack.capabilities, ...resume.params }, executionHost: host }));
    for (let i = 0; i < 300 && c.scrollbacks + c.resumed === before; i++) {
      if (gone) throw new Error("refused: " + JSON.stringify(c.log.slice(-2)));
      await new Promise((r) => setTimeout(r, 50));
    }
    if (c.scrollbacks + c.resumed === before) throw new Error("no first picture");
    return { resumed: c.resumed, cols: term.cols, rows: term.rows, asked: Object.keys(resume.params) };
  },
  start() {
    reset();
    return true;
  },
  pos() {
    const { log, on, last, ...r } = c;
    return { ...r, live: !gone };
  },
  log() {
    return c.log;
  },
  stand(on) {
    still = on;
    if (!on) pump();
    return true;
  },
  async size(cols, rows) {
    size = { cols, rows };
    const r = (await request("terminal.updateViewport", { terminal: handle, client: { id: pairing.deviceToken, type: "mobile" }, viewport: size })).result;
    if (r?.applied ?? r?.updateViewport?.applied) term.resize(cols, rows);
    return r;
  },
  close() {
    resume.stop(initialized);
    socket?.close();
    socket = null;
    gone = true;
    return true;
  },
  async type(t) {
    return (await request("terminal.send", { terminal: handle, text: t, enter: true, client: { id: pairing.deviceToken, type: "mobile" } })).result;
  },
  rows() {
    return rowsOf();
  },
  has(t) {
    return !still && !pageBusy && page.length === 0 && rowsOf().includes(t);
  }
};
process.on("message", async (m) => {
  try {
    process.send({ id: m.id, result: await ops[m.op](...m.args) ?? null });
  } catch (e) {
    process.send({ id: m.id, error: String(e.stack ?? e).slice(0, 600) });
  }
});
process.send({ ready: true });
