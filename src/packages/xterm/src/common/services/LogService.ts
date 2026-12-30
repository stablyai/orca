/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { Disposable } from '../Lifecycle';
import { ILogService, IOptionsService, LogLevelEnum } from './Services';

type LogType = (message?: any, ...optionalParams: any[]) => void;

interface IConsole {
  log: LogType;
  error: LogType;
  info: LogType;
  trace: LogType;
  warn: LogType;
}

// console is available on both node.js and browser contexts but the common
// module doesn't depend on them so we need to explicitly declare it.
declare const console: IConsole;

const optionsKeyToLogLevel: { [key: string]: LogLevelEnum } = {
  trace: LogLevelEnum.TRACE,
  debug: LogLevelEnum.DEBUG,
  info: LogLevelEnum.INFO,
  warn: LogLevelEnum.WARN,
  error: LogLevelEnum.ERROR,
  off: LogLevelEnum.OFF
};

const LOG_PREFIX = 'xterm.js: ';

export class LogService extends Disposable implements ILogService {
  public serviceBrand: any;

  private _logLevel: LogLevelEnum = LogLevelEnum.OFF;
  public get logLevel(): LogLevelEnum { return this._logLevel; }

  constructor(
    private readonly _optionsService: IOptionsService
  ) {
    super();
    this._updateLogLevel();
    this._register(this._optionsService.onSpecificOptionChange('logLevel', () => this._updateLogLevel()));
  }

  private _updateLogLevel(): void {
    this._logLevel = optionsKeyToLogLevel[this._optionsService.rawOptions.logLevel];
  }

  private _evalLazyOptionalParams(optionalParams: any[]): void {
    for (let i = 0; i < optionalParams.length; i++) {
      if (typeof optionalParams[i] === 'function') {
        optionalParams[i] = optionalParams[i]();
      }
    }
  }

  private _logWith(level: 'trace' | 'debug' | 'info' | 'warn' | 'error', message: string, optionalParams: any[]): void {
    this._evalLazyOptionalParams(optionalParams);
    // Orca: read rawOptions.logger directly so logging does not materialize the lazy options facade,
    // and call console methods directly so `console` does not escape into Bun AOT --trim.
    const logger = this._optionsService.rawOptions.logger;
    if (logger) {
      if (level === 'trace') {
        logger.trace(message, ...optionalParams);
      } else if (level === 'debug') {
        logger.debug(message, ...optionalParams);
      } else if (level === 'info') {
        logger.info(message, ...optionalParams);
      } else if (level === 'warn') {
        logger.warn(message, ...optionalParams);
      } else {
        logger.error(message, ...optionalParams);
      }
      return;
    }
    const prefixed = LOG_PREFIX + message;
    if (level === 'info') {
      console.info(prefixed, ...optionalParams);
    } else if (level === 'warn') {
      console.warn(prefixed, ...optionalParams);
    } else if (level === 'error') {
      console.error(prefixed, ...optionalParams);
    } else {
      console.log(prefixed, ...optionalParams);
    }
  }

  public trace(message: string, ...optionalParams: any[]): void {
    if (this._logLevel <= LogLevelEnum.TRACE) {
      this._logWith('trace', message, optionalParams);
    }
  }

  public debug(message: string, ...optionalParams: any[]): void {
    if (this._logLevel <= LogLevelEnum.DEBUG) {
      this._logWith('debug', message, optionalParams);
    }
  }

  public info(message: string, ...optionalParams: any[]): void {
    if (this._logLevel <= LogLevelEnum.INFO) {
      this._logWith('info', message, optionalParams);
    }
  }

  public warn(message: string, ...optionalParams: any[]): void {
    if (this._logLevel <= LogLevelEnum.WARN) {
      this._logWith('warn', message, optionalParams);
    }
  }

  public error(message: string, ...optionalParams: any[]): void {
    if (this._logLevel <= LogLevelEnum.ERROR) {
      this._logWith('error', message, optionalParams);
    }
  }
}
