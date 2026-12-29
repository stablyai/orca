// The web twin: the iOS slider is an @expo/ui native view the web build stubs to its children,
// which shows the value and no control. This one is a drag-or-tap track over the same chrome.
import { SliderApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React, { useState } from "react";
import { Text, useColorScheme, View, type ViewProps } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";

function sliderValue(value: unknown, min: number, max: number): number {
  const numericValue = typeof value === "number" ? value : min;
  return Math.min(max, Math.max(min, numericValue));
}

function displayValue(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export const Slider = createReactComponent(SliderApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [lightPrimary, darkPrimary] = useCSSVariable([
    "--color-a2ui-primary",
    "--color-a2ui-dark-primary",
  ]);
  const min = typeof props.min === "number" ? props.min : 0;
  const max = typeof props.max === "number" ? props.max : 100;
  const value = sliderValue(props.value, min, max);
  const validationMessage = props.validationErrors?.[0];
  const accentColor = String(colorScheme === "dark" ? darkPrimary : lightPrimary);
  const [trackWidth, setTrackWidth] = useState(0);
  const fraction = max === min ? 0 : (value - min) / (max - min);
  // Numeric dimensions: the declared View props take numbers, and the measured track width is
  // what the pointer math already uses.
  const filledWidth = Math.round(fraction * trackWidth);
  const thumbLeft = filledWidth - 8;
  const step = (max - min) / 100;

  const commit = (next: number): void => {
    props.setValue(Math.min(max, Math.max(min, next)));
  };

  const commitX = (x: number): void => {
    if (trackWidth <= 0) return;
    const clamped = Math.min(1, Math.max(0, x / trackWidth));
    commit(min + (max - min) * clamped);
  };

  // Keyboard operation: the same bounded update path the pointer takes, in slider steps.
  const onKeyDown = (event: { key?: string; preventDefault: () => void }): void => {
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        next = value - step;
        break;
      case "ArrowRight":
      case "ArrowUp":
        next = value + step;
        break;
      case "PageDown":
        next = value - step * 10;
        break;
      case "PageUp":
        next = value + step * 10;
        break;
      case "Home":
        next = min;
        break;
      case "End":
        next = max;
        break;
      default:
        return;
    }
    event.preventDefault();
    commit(next);
  };

  // RN's ViewProps types neither onKeyDown nor the aria slider attributes; the web runtime
  // forwards all of them, so the keyboard boundary is typed once here.
  const trackA11y = {
    onKeyDown,
    tabIndex: 0,
    role: "slider",
    "aria-label": props.label,
    "aria-valuemin": min,
    "aria-valuemax": max,
    "aria-valuenow": value
  } as unknown as ViewProps;

  return (
    <View className="m-a2ui-leaf w-full gap-2">
      <View className="flex-row items-center justify-between gap-3">
        {props.label ? (
          <Text className="text-sm font-semibold text-a2ui-text dark:text-a2ui-dark-text">
            {props.label}
          </Text>
        ) : null}
        <Text className="text-sm font-semibold text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
          {displayValue(value)}
        </Text>
      </View>
      <View
        className="py-2"
        onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onResponderGrant={(event) => commitX(event.nativeEvent.locationX)}
        onResponderMove={(event) => commitX(event.nativeEvent.locationX)}
        {...trackA11y}
      >
        <View className="h-1.5 w-full rounded-full bg-a2ui-surface-muted dark:bg-a2ui-dark-surface-muted">
          <View
            className="h-1.5 rounded-full"
            style={{ width: filledWidth, backgroundColor: accentColor }}
          />
        </View>
        {/* pointerEvents none: a press on the thumb reports locationX relative to the thumb,
            and the track's handlers divide by the track width. */}
        <View
          className="absolute top-1 h-4 w-4 rounded-full border-2 border-a2ui-surface dark:border-a2ui-dark-surface"
          style={{ left: thumbLeft, backgroundColor: accentColor }}
          pointerEvents="none"
        />
      </View>
      {validationMessage ? (
        <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
          {validationMessage}
        </Text>
      ) : null}
    </View>
  );
});