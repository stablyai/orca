import { BundleRoute } from './bundle-store';

export const BRIDGE_PROTOCOL_VERSION = 1;
export const BRIDGE_MAX_MESSAGE_BYTES = 640 * 1024;
export const BRIDGE_MAX_REPLY_BYTES = 8 * 1024 * 1024;
export const BRIDGE_MAX_PENDING_REQUESTS = 64;
export const BRIDGE_MAX_SUBSCRIPTIONS = 32;

export const BRIDGE_SHELL_GRANTS: string[] = [
  'fault',
  'rpcEnvelope',
  'hostCatalogs',
  'externalLinkLong'
];

export const MOBILE_WEB_SHELL_GRANTS: string[] = [
  'navigate',
  'storage',
  'externalLink',
  'haptics',
  'externalNavigation',
  'screencastBinary'
];

export const IMPLEMENTED_NATIVE_VERBS: string[] = [
  'native.clipboard.write',
  'native.clipboard.read',
  'native.media.pick',
  'native.media.read',
  'native.media.release',
  'native.media.name',
  'native.media.skipped',
  'native.audio.start',
  'native.audio.read',
  'native.audio.stop',
  'native.storage.read'
];

export const BRIDGE_NATIVE_VERBS: string[] = [
  'native.clipboard.write',
  'native.clipboard.read',
  'native.media.pick',
  'native.media.read',
  'native.media.release',
  'native.media.name',
  'native.media.skipped',
  'native.audio.start',
  'native.audio.read',
  'native.audio.stop',
  'native.storage.read',
  'native.pdf.view',
  'native.document.view',
  'native.file.share',
  'native.image.act',
  'native.speech.act',
  'native.store.rows',
  'native.a11y.announce',
  'native.link.open',
  'native.sharedagents.act',
  'native.pairings.installations'
];

export interface RouteGrantPair {
  pathname: string;
  grants: string[];
}

export interface ServedRoute {
  pattern: string;
  grants: string[];
  canOwnHostArea: boolean;
  canOwnHostAreaAcrossLayouts: boolean;
}

export interface RouteView {
  route: ServedRoute;
  pageRoutes: string[];
  pageRouteGrants: RouteGrantPair[];
  routeGrants: string[];
  ownsHostArea: boolean;
}

export function implementedGrants(): string[] {
  const grants: string[] = [];
  const add = (name: string): void => {
    for (let index = 0; index < grants.length; index++) {
      if (grants[index] === name) {
        return;
      }
    }
    grants.push(name);
  };
  for (let index = 0; index < BRIDGE_SHELL_GRANTS.length; index++) {
    add(BRIDGE_SHELL_GRANTS[index]);
  }
  for (let index = 0; index < MOBILE_WEB_SHELL_GRANTS.length; index++) {
    add(MOBILE_WEB_SHELL_GRANTS[index]);
  }
  for (let index = 0; index < IMPLEMENTED_NATIVE_VERBS.length; index++) {
    add(IMPLEMENTED_NATIVE_VERBS[index]);
  }
  return grants;
}

export function isGrantImplemented(name: string, implemented: string[]): boolean {
  for (let index = 0; index < implemented.length; index++) {
    if (implemented[index] === name) {
      return true;
    }
  }
  return false;
}

function effectiveRouteGrants(route: BundleRoute, implemented: string[]): string[] {
  const grants: string[] = [];
  for (let index = 0; index < route.grants.length; index++) {
    const grant = route.grants[index];
    if (isGrantImplemented(grant, implemented) && !grants.some((item: string) => item === grant)) {
      grants.push(grant);
    }
  }
  const optional = route.optionalGrants ?? [];
  for (let index = 0; index < optional.length; index++) {
    const grant = optional[index];
    if (isGrantImplemented(grant, implemented) && !grants.some((item: string) => item === grant)) {
      grants.push(grant);
    }
  }
  return grants;
}

function isRouteServed(route: BundleRoute, implemented: string[]): boolean {
  for (let index = 0; index < route.grants.length; index++) {
    if (!isGrantImplemented(route.grants[index], implemented)) {
      return false;
    }
  }
  return true;
}

export function matchesRoutePattern(pathname: string, pattern: string): boolean {
  let path = pathname;
  if (path.length > 1 && path.endsWith('/')) {
    path = path.slice(0, path.length - 1);
  }
  let pat = pattern;
  if (pat.length > 1 && pat.endsWith('/')) {
    pat = pat.slice(0, pat.length - 1);
  }
  const actual = path.split('/');
  const expected = pat.split('/');
  let ai = 0;
  for (let ei = 0; ei < expected.length; ei++) {
    const segment = expected[ei];
    if (segment.startsWith('[...') && segment.endsWith(']')) {
      return ai < actual.length;
    }
    if (ai >= actual.length) {
      return false;
    }
    if (segment.startsWith('[') && segment.endsWith(']')) {
      if (actual[ai].length === 0) {
        return false;
      }
    } else if (segment !== actual[ai]) {
      return false;
    }
    ai += 1;
  }
  return ai === actual.length;
}

export function servedRoutes(manifestRoutes: BundleRoute[] | undefined): ServedRoute[] {
  if (manifestRoutes === undefined) {
    return [];
  }
  const implemented = implementedGrants();
  const result: ServedRoute[] = [];
  for (let index = 0; index < manifestRoutes.length; index++) {
    const route = manifestRoutes[index];
    if (!isRouteServed(route, implemented)) {
      continue;
    }
    result.push({
      pattern: route.pathname,
      grants: effectiveRouteGrants(route, implemented),
      canOwnHostArea: route.canOwnHostArea === true,
      canOwnHostAreaAcrossLayouts: route.canOwnHostAreaAcrossLayouts === true
    });
  }
  return result;
}

function hostAreaRoot(pathname: string): string | null {
  const parts = pathname.split('/');
  if (parts.length < 3 || parts[0] !== '' || parts[1] !== 'h' || parts[2].length === 0) {
    return null;
  }
  return `/h/${parts[2]}`;
}

function unionGrants(routes: ServedRoute[]): string[] {
  const result: string[] = [];
  for (let routeIndex = 0; routeIndex < routes.length; routeIndex++) {
    const grants = routes[routeIndex].grants;
    for (let grantIndex = 0; grantIndex < grants.length; grantIndex++) {
      const grant = grants[grantIndex];
      if (!result.some((item: string) => item === grant)) {
        result.push(grant);
      }
    }
  }
  if (
    isGrantImplemented('native.storage.read', implementedGrants()) &&
    !result.some((item: string) => item === 'native.storage.read')
  ) {
    result.push('native.storage.read');
  }
  return result;
}

export function routeViewFor(
  pathname: string,
  manifestRoutes: BundleRoute[] | undefined,
  wide: boolean = true
): RouteView | null {
  const routes = servedRoutes(manifestRoutes);
  const root = hostAreaRoot(pathname);
  if (wide) {
    const rootOwned =
      root !== null &&
      routes.some(
        (route: ServedRoute) =>
          route.canOwnHostArea && matchesRoutePattern(root, route.pattern)
      );
    if (!rootOwned) {
      return null;
    }
  }
  let matched: ServedRoute | null = null;
  for (let index = 0; index < routes.length; index++) {
    if (matchesRoutePattern(pathname, routes[index].pattern)) {
      if (matched === null || routes[index].pattern.length > matched.pattern.length) {
        matched = routes[index];
      }
    }
  }
  const canOwnHostArea = root !== null && routes.some(
    (route: ServedRoute) => route.canOwnHostArea && matchesRoutePattern(root, route.pattern)
  );
  const ownsHostArea = canOwnHostArea && pathname === root;
  if (matched === null && !ownsHostArea) {
    return null;
  }
  const pageRoutes: string[] = [];
  const pageRouteGrants: RouteGrantPair[] = [];
  for (let index = 0; index < routes.length; index++) {
    pageRoutes.push(routes[index].pattern);
    pageRouteGrants.push({ pathname: routes[index].pattern, grants: routes[index].grants });
  }
  let routeGrants: string[];
  if (ownsHostArea) {
    routeGrants = unionGrants(routes);
  } else {
    routeGrants = matched !== null ? matched.grants : [];
  }
  return {
    route: matched !== null ? matched : routes[0],
    pageRoutes: pageRoutes,
    pageRouteGrants: pageRouteGrants,
    routeGrants: routeGrants,
    ownsHostArea: ownsHostArea
  };
}

export function hasImplementedGrant(name: string): boolean {
  return isGrantImplemented(name, implementedGrants());
}
