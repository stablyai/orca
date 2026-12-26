import React from "react";
import { Pressable, useColorScheme } from "react-native";
import { useCSSVariable } from "uniwind";
import { createReactComponent } from "../../adapter";
import { ButtonApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { TextColorProvider } from "../../context/TextColorContext";

type ButtonVariant = "primary" | "secondary" | "borderless";

const baseButtonClass =
  "m-a2ui-leaf flex-row items-center justify-center rounded-xl border px-4 py-2";

function getButtonPresentation({
  disabled,
  disabledText,
  primaryText,
  variant,
}: {
  disabled: boolean;
  disabledText: string;
  primaryText: string;
  variant: ButtonVariant;
}): { className: string; textColor?: string } {
  if (variant === "primary") {
    return {
      className: disabled
        ? "bg-a2ui-disabled dark:bg-a2ui-dark-disabled border-a2ui-disabled dark:border-a2ui-dark-disabled"
        : "bg-a2ui-primary dark:bg-a2ui-dark-primary border-a2ui-primary dark:border-a2ui-dark-primary",
      textColor: disabled ? disabledText : primaryText,
    };
  }

  if (variant === "borderless") {
    return {
      className: "bg-transparent border-transparent",
      textColor: disabled ? disabledText : undefined,
    };
  }

  return {
    className: disabled
      ? "bg-a2ui-surface-muted dark:bg-a2ui-dark-surface-muted border-a2ui-border dark:border-a2ui-dark-border"
      : "bg-a2ui-surface dark:bg-a2ui-dark-surface border-a2ui-border dark:border-a2ui-dark-border",
    textColor: disabled ? disabledText : undefined,
  };
}

export const Button = createReactComponent(
  ButtonApi,
  ({ props, buildChild }) => {
    const colorScheme = useColorScheme();
    const [
      lightPrimaryText,
      darkPrimaryText,
      lightDisabledText,
      darkDisabledText,
    ] = useCSSVariable([
      "--color-a2ui-primary-text",
      "--color-a2ui-dark-primary-text",
      "--color-a2ui-disabled-text",
      "--color-a2ui-dark-disabled-text",
    ]);
    const primaryText = String(
      colorScheme === "dark" ? darkPrimaryText : lightPrimaryText,
    );
    const disabledText = String(
      colorScheme === "dark" ? darkDisabledText : lightDisabledText,
    );
    const variant = (props.variant ?? "secondary") as ButtonVariant;
    const dispatchAction =
      typeof props.action === "function" ? props.action : undefined;
    const disabled = props.isValid === false || !dispatchAction;
    const presentation = getButtonPresentation({
      disabled,
      disabledText,
      primaryText,
      variant,
    });

    const handlePress = () => {
      if (!disabled && dispatchAction) {
        dispatchAction();
      }
    };

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        onPress={handlePress}
        disabled={disabled}
        className={`${baseButtonClass} ${presentation.className}`}
        style={({ pressed }) => [
          pressed && !disabled ? { opacity: 0.8 } : null,
          disabled ? { opacity: 0.5 } : null,
        ]}
      >
        <TextColorProvider value={presentation.textColor}>
          {props.child ? buildChild(props.child) : null}
        </TextColorProvider>
      </Pressable>
    );
  },
);
